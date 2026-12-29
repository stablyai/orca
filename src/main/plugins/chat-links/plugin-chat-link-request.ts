import {
  pluginChatLinkActionSchema,
  pluginChatLinkCardSchema,
  pluginChatLinkPressResultSchema,
  pluginChatLinkRequestSchema,
  PLUGIN_CHAT_LINK_RESOLVE_LIMIT,
  type PluginChatLinkAnswer,
  type PluginChatLinkRequestKind
} from '#shared/plugins/contributions/plugin-chat-link-contribution'
import { errorMessage } from '#shared/errors/error-message'
import type { PluginCapabilityKind } from '#shared/plugins/capabilities/plugin-capabilities'
import { normalizePluginErrorCode } from '#shared/plugins/frames/plugin-protocol'
import { measureStructuredCloneMessage } from '#shared/plugins/frames/plugin-panel-message-budget'
import { PLUGIN_PANEL_POST_MAX_BYTES } from '#shared/plugins/workers/plugin-panel-bridge-protocol'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import {
  pluginRevealRevision,
  type PluginPanelRevealRefusal,
  type PluginPanelRevealTarget
} from '../panels/plugin-panel-reveals'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'

const TIMEOUT_MS: Record<PluginChatLinkRequestKind, number> = {
  resolve: 5_000,
  card: 5_000,
  open: 10_000,
  press: 30_000
}

export type PluginChatLinkRequestDeps = {
  findApprovedPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
  ensureWorker: (plugin: ValidDiscoveredPlugin) => Promise<PluginWorkerHandle>
  /** What the user approved, null when not approved. */
  grantedCapabilities: (pluginKey: string) => readonly PluginCapabilityKind[] | null
  /** The caller binds the asking window; this names the plugin revision whose worker answered. */
  /** Resolves with why the reveal was refused, or null once it is on its way. */
  reveal: (
    target: Omit<PluginPanelRevealTarget, 'ownerKey'>,
    payload: unknown
  ) => Promise<PluginPanelRevealRefusal | null>
  log: (pluginKey: string) => (line: string) => void
}

function answerOf(
  kind: PluginChatLinkRequestKind,
  raw: unknown
): { answer: PluginChatLinkAnswer } | { error: string } {
  if (kind === 'resolve') {
    if (raw === null) {
      return { answer: { kind, known: null } }
    }
    if (!Array.isArray(raw)) {
      return { error: 'resolve must answer an array of the texts that exist' }
    }
    const known = raw.filter((text): text is string => typeof text === 'string')
    return { answer: { kind, known: known.slice(0, PLUGIN_CHAT_LINK_RESOLVE_LIMIT) } }
  }
  if (raw === null) {
    return {
      answer:
        kind === 'card'
          ? { kind, card: null }
          : kind === 'open'
            ? { kind, action: { kind: 'none' } }
            : { kind, result: {} }
    }
  }
  const malformed = (issues: readonly { message: string }[]) => ({
    error: `${kind} answer is malformed: ${issues[0]?.message ?? ''}`
  })
  if (kind === 'card') {
    const parsed = pluginChatLinkCardSchema.safeParse(raw)
    return parsed.success ? { answer: { kind, card: parsed.data } } : malformed(parsed.error.issues)
  }
  if (kind === 'open') {
    const parsed = pluginChatLinkActionSchema.safeParse(raw)
    return parsed.success
      ? { answer: { kind, action: parsed.data } }
      : malformed(parsed.error.issues)
  }
  const parsed = pluginChatLinkPressResultSchema.safeParse(raw)
  return parsed.success ? { answer: { kind, result: parsed.data } } : malformed(parsed.error.issues)
}

/** `ensureWorker` can queue for a worker slot, so that wait counts against the request's time. */
async function workerBy(
  ensuring: Promise<PluginWorkerHandle>,
  timeoutMs: number
): Promise<PluginWorkerHandle> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new PluginHostCallError('timeout', 'the plugin worker did not start in time')),
      timeoutMs
    )
  })
  try {
    return await Promise.race([ensuring, late])
  } finally {
    clearTimeout(timer)
  }
}

/** One chat link request from a chat, through the plugin's worker. */
export async function requestPluginChatLink(
  deps: PluginChatLinkRequestDeps,
  pluginKey: string,
  rawRequest: unknown,
  signal?: AbortSignal
): Promise<PluginChatLinkAnswer> {
  const request = pluginChatLinkRequestSchema.parse(rawRequest)
  const plugin = deps.findApprovedPlugin(pluginKey)
  if (!plugin?.manifest.main) {
    throw new PluginHostCallError('unavailable', 'this plugin has no worker to answer chat links')
  }
  const declared = plugin.manifest.contributes.chatLinks.find((link) => link.id === request.link)
  if (!declared) {
    throw new PluginHostCallError(
      'invalid_params',
      `no contributes.chatLinks entry ${request.link}`
    )
  }
  let raw: unknown
  try {
    const deadline = Date.now() + TIMEOUT_MS[request.kind]
    const worker = await workerBy(deps.ensureWorker(plugin), TIMEOUT_MS[request.kind])
    if (!worker.requestChatLink) {
      throw new PluginHostCallError('unavailable', 'this worker cannot answer chat links')
    }
    // Why here: the same grant as workspace events, as it stands when the id would leave.
    const mayRead = deps.grantedCapabilities(pluginKey)?.includes('workspace:read')
    const sent = mayRead ? request : { ...request, workspaceId: null }
    raw = await worker.requestChatLink(sent, Math.max(1, deadline - Date.now()), signal)
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
    const message = errorMessage(error)
    deps.log(pluginKey)(`chat link ${request.link} ${request.kind} failed: ${message}`)
    throw new PluginHostCallError(normalizePluginErrorCode(code), message)
  }
  // Why measured first: an answer is parsed and kept in main, so its size is checked before that.
  if (measureStructuredCloneMessage(raw ?? null, PLUGIN_PANEL_POST_MAX_BYTES).refusal) {
    const message = `${request.kind} answer is over ${PLUGIN_PANEL_POST_MAX_BYTES / 1024} KiB`
    deps.log(pluginKey)(`chat link ${request.link}: ${message}`)
    throw new PluginHostCallError('too_large', message)
  }
  const result = answerOf(request.kind, raw ?? null)
  if ('error' in result) {
    deps.log(pluginKey)(`chat link ${request.link}: ${result.error}`)
    throw new PluginHostCallError('action_failed', result.error)
  }
  const { answer } = result
  if (answer.kind === 'open' && answer.action.kind === 'panel') {
    const { panel: panelId, reveal } = answer.action
    if (!plugin.manifest.contributes.panels.some((panel) => panel.id === panelId)) {
      throw new PluginHostCallError('action_failed', `no panel ${panelId} to open`)
    }
    if (reveal !== undefined) {
      const revision = pluginRevealRevision(plugin)
      const target = { pluginKey, panelId, revision, document: signal }
      const refusal = await deps.reveal(target, reveal)
      // Why fail: opening the panel without the entry would look like the click worked.
      if (refusal) {
        const message = `panel ${panelId} not opened: ${refusal.reason}`
        throw new PluginHostCallError(refusal.code, message)
      }
    }
    // Why without the reveal: it is for the panel; the chat only needs to know which panel opens.
    return { kind: 'open', action: { kind: 'panel', panel: panelId } }
  }
  return answer
}
