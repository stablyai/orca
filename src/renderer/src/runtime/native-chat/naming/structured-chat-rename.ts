import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { normalizeAgentSessionConversationName } from '#shared/agent-session/conversation-naming/agent-session-conversation-name'
import { STRUCTURED_AGENT_SESSION_RENAME_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'
import { isRuntimeCompatBlockError } from '../../rpc/compatibility/runtime-protocol-compat'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredAgentSessionHostCapabilityState } from '#shared/agent-session/capabilities/structured-agent-session-host-capability'
import {
  structuredAgentSessionHostCapabilityState,
  supportsStructuredAgentSessionRename
} from '../host-capabilities/structured-agent-session-host-support'
import {
  structuredAgentSessionTargetForHost,
  structuredAgentSessionOwnerForTab,
  legacyStructuredChatRenameOwner,
  executionHostIdForStructuredTarget
} from '../session-ownership/structured-agent-session-owner'
import { sendTabChangeToLayoutOwner } from '@/store/terminals/tabs/presentation/tab-change-through-layout-owner'
import {
  captureStructuredChatRename,
  sameStructuredRenameHost,
  type StructuredChatRenameStop
} from './structured-chat-rename-action'

type RenameOutcome =
  | 'success'
  | StructuredChatRenameStop
  | 'alias-changed'
  | 'missing-target'
  | 'rename-unsupported'
  | 'fallback-failed'
  | 'capability-unknown'
  | 'rpc-error'
  | 'empty-name'

const isUserStopped = (outcome: RenameOutcome | null): outcome is 'superseded' | 'tab-closed' =>
  outcome === 'superseded' || outcome === 'tab-closed'

const isExpectedOutcome = (outcome: RenameOutcome): boolean =>
  outcome === 'success' ||
  isUserStopped(outcome) ||
  outcome === 'rename-unsupported' ||
  outcome === 'missing-target' ||
  outcome === 'empty-name'

const toldUnsupportedHosts = new WeakMap<() => AppState, Set<string>>()

/**
 * Names a chat on the host that owns it: the one name Session History, tabs, sidebars and phones
 * read, so it outlives the tab. A host that cannot save it (or runs an incompatible version) keeps
 * the name on this window's tab, as before names were saved there.
 */
export async function renameStructuredChatTab(
  get: () => AppState,
  tab: Tab,
  title: string | null,
  opts: { recordInteraction?: boolean } | undefined,
  keepOnTab: () => boolean | Promise<boolean>,
  action = captureStructuredChatRename(get, tab)
): Promise<void> {
  let outcome: RenameOutcome
  try {
    outcome = await submitRename(get, tab, title, opts, keepOnTab, action)
  } finally {
    action.finish()
  }
  tellRenameOutcome(get, outcome, action.owner)
  const detail = { outcome, target: action.target?.kind ?? 'none' }
  if (isExpectedOutcome(outcome)) {
    console.info('[structured-chat-rename] outcome', detail)
  } else {
    console.warn('[structured-chat-rename] outcome', detail)
  }
}

async function renameHostCapabilityState(
  target: RuntimeClientTarget
): Promise<StructuredAgentSessionHostCapabilityState> {
  if (target.kind === 'local') {
    return structuredAgentSessionHostCapabilityState(
      target,
      STRUCTURED_AGENT_SESSION_RENAME_RUNTIME_CAPABILITY
    )
  }
  try {
    return (await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      STRUCTURED_AGENT_SESSION_RENAME_RUNTIME_CAPABILITY
    ))
      ? 'supported'
      : 'unsupported'
  } catch (error) {
    // A compat-blocked host answered and cannot accept host RPCs; keep the window-local alias.
    return isRuntimeCompatBlockError(error) ? 'unsupported' : 'unknown'
  }
}

async function submitRename(
  get: () => AppState,
  tab: Tab,
  title: string | null,
  opts: { recordInteraction?: boolean } | undefined,
  keepOnTab: () => boolean | Promise<boolean>,
  action: ReturnType<typeof captureStructuredChatRename>
): Promise<RenameOutcome> {
  const loaded = action.stopped()
  if (loaded) {
    return loaded
  }
  const { target } = action
  const support = target ? await renameHostCapabilityState(target) : null
  const checked = action.stopped()
  if (checked) {
    return checked
  }
  if (support === 'unknown') {
    // Do not fall back to a window-local alias on transient reachability failures.
    return 'capability-unknown'
  }
  if (!target || support !== 'supported') {
    if (!action.aliasCurrent()) {
      return 'alias-changed'
    }
    let kept: boolean
    try {
      kept = await keepOnTab()
    } catch (error) {
      console.warn('[structured-chat-rename] fallback rename failed', error)
      kept = false
    }
    if (!kept) {
      const stopped = action.stopped()
      return isUserStopped(stopped) ? stopped : 'fallback-failed'
    }
    return target ? 'rename-unsupported' : 'missing-target'
  }
  const name = normalizeAgentSessionConversationName(title)
  if (name === null) {
    // Clearing would leave the chat with no name for good: naming runs once, on the first message.
    toast.error(translate('components.tab.bar.chatRename.empty', "A chat name can't be empty"))
    return 'empty-name'
  }
  if (opts?.recordInteraction !== false) {
    get().recordFeatureInteraction?.('terminal-tabs')
  }
  try {
    await callRuntimeRpc(target, 'agentSession.rename', {
      sessionId: tab.entityId,
      name
    })
  } catch (error) {
    console.warn('[structured-chat-rename] rename failed', error)
    if (!isUserStopped(action.stopped())) {
      toast.error(translate('components.tab.bar.chatRename.failed', "Couldn't rename this chat"))
    }
    return 'rpc-error'
  }
  if (action.stopped()) {
    return 'success'
  }
  if (action.retainAlias) {
    if (action.aliasCurrent()) {
      get().setTabCustomLabel(tab.id, name, { recordInteraction: false })
    }
    return 'success'
  }
  await dropLegacyAlias(
    get,
    tab,
    tab.customLabel ?? null,
    executionHostIdForStructuredTarget(target),
    structuredAgentSessionOwnerForTab,
    action.current
  )
  return 'success'
}

function tellRenameOutcome(
  get: () => AppState,
  outcome: RenameOutcome,
  owner: string | undefined
): void {
  if (outcome === 'stale-action' || outcome === 'alias-changed' || outcome === 'fallback-failed') {
    toast.error(translate('components.tab.bar.chatRename.failed', "Couldn't rename this chat"))
  } else if (outcome === 'capability-unknown') {
    toast.error(translate('components.tab.bar.chatRename.failed', "Couldn't rename this chat"), {
      description: translate(
        'components.tab.bar.chatRename.hostUnreachable',
        "Orca couldn't confirm this chat's host can save names. Try again once it's connected."
      )
    })
  } else if (outcome === 'rename-unsupported' && owner) {
    // Notify once per unsupported or incompatible host per window so repeated window-local renames stay quiet.
    let told = toldUnsupportedHosts.get(get)
    if (!told) {
      told = new Set()
      toldUnsupportedHosts.set(get, told)
    }
    if (!told.has(owner)) {
      told.add(owner)
      toast.info(
        translate('components.tab.bar.chatRename.windowOnly', 'Renamed in this window only'),
        {
          description: translate(
            'components.tab.bar.chatRename.windowOnlyUnavailable',
            "Saving chat names isn't available on this host or the Orca versions are incompatible, so other windows and devices keep the old name."
          )
        }
      )
    }
  }
}

/** Saves a name the user gave before the chat had one; false when its host can't take it. */
export async function nameChatUnlessUserNamed(
  target: RuntimeClientTarget,
  sessionId: string,
  name: string
): Promise<boolean> {
  if (!(await supportsStructuredAgentSessionRename(target))) {
    return false
  }
  try {
    await callRuntimeRpc(target, 'agentSession.rename', { sessionId, name, legacyAlias: true })
    return true
  } catch (error) {
    console.warn('[structured-chat-rename] saving an earlier name failed', error)
    return false
  }
}

/**
 * Uploads a tab rename this window saved before names lived on the host. The host takes it only
 * while the chat still has Orca's own name, so a later rename from any window wins; either way the
 * host's name is the chat's name from then on and the tab stops carrying its own.
 */
export async function uploadLegacyStructuredChatRename(
  get: () => AppState,
  tab: Tab,
  alias: string,
  name: string
): Promise<boolean> {
  const target = structuredAgentSessionTargetForHost(legacyStructuredChatRenameOwner(get(), tab))
  if (!target || !(await nameChatUnlessUserNamed(target, tab.entityId, name))) {
    return false
  }
  return dropLegacyAlias(
    get,
    tab,
    alias,
    executionHostIdForStructuredTarget(target),
    legacyStructuredChatRenameOwner
  )
}

/** Clears a stale window-local chat alias when the user explicitly regenerates the host title. */
export function clearLegacyStructuredChatCustomLabel(
  get: () => AppState,
  worktreeId: string,
  tabId: string,
  alias: string,
  target: RuntimeClientTarget
): Promise<boolean> {
  const tab = get().unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
  if (!tab || tab.contentType !== 'agent-session' || tab.customLabel !== alias) {
    return Promise.resolve(true)
  }
  return dropLegacyAlias(get, tab, alias, executionHostIdForStructuredTarget(target))
}

/** Restores a legacy alias cleared before a refused regeneration, unless the tab changed since. */
export function restoreLegacyStructuredChatCustomLabel(
  get: () => AppState,
  worktreeId: string,
  tabId: string,
  alias: string,
  target: RuntimeClientTarget
): Promise<boolean> {
  const tab = get().unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
  if (!tab || tab.contentType !== 'agent-session' || tab.customLabel !== null) {
    return Promise.resolve(false)
  }
  const owner = executionHostIdForStructuredTarget(target)
  const matches = () => {
    const latest = get()
    const current = latest.unifiedTabsByWorktree[tab.worktreeId]?.find(
      (entry) => entry.id === tab.id
    )
    return (
      current?.contentType === 'agent-session' &&
      current.entityId === tab.entityId &&
      current.customLabel === null &&
      sameStructuredRenameHost(structuredAgentSessionOwnerForTab(latest, current), owner)
    )
  }
  const restore = () => {
    if (matches()) {
      get().setTabCustomLabel(tab.id, alias, { recordInteraction: false })
    }
  }
  return new Promise((resolve) => {
    if (
      !sendTabChangeToLayoutOwner(
        get(),
        tab,
        (id) => ({
          type: 'renameTab',
          tabId: id,
          kind: 'custom',
          title: alias
        }),
        () => {
          restore()
          resolve(true)
        },
        {
          shown: () => {
            restore()
            resolve(true)
          },
          refused: () => resolve(false)
        }
      )
    ) {
      restore()
      resolve(true)
    }
  })
}

/** Clears the tab's own name only if it is still the one the host just answered for. */
async function dropLegacyAlias(
  get: () => AppState,
  tab: Tab,
  alias: string | null,
  owner: string,
  ownerForTab = structuredAgentSessionOwnerForTab,
  isCurrent = () => true
): Promise<boolean> {
  if (alias === null) {
    return true
  }
  const state = get()
  const matches = () => {
    const latest = get()
    const current = latest.unifiedTabsByWorktree[tab.worktreeId]?.find(
      (entry) => entry.id === tab.id
    )
    return (
      isCurrent() &&
      current?.contentType === 'agent-session' &&
      current.entityId === tab.entityId &&
      current.customLabel === alias &&
      sameStructuredRenameHost(ownerForTab(latest, current), owner)
    )
  }
  if (!matches()) {
    return true
  }
  const clear = () => {
    if (matches()) {
      get().setTabCustomLabel(tab.id, null, { recordInteraction: false })
    }
  }
  return new Promise((resolve) => {
    if (
      !sendTabChangeToLayoutOwner(
        state,
        tab,
        (id) => ({
          type: 'renameTab',
          tabId: id,
          kind: 'custom',
          title: null,
          expected: { entityId: tab.entityId, executionHostId: owner, customTitle: alias }
        }),
        () => {
          clear()
          resolve(true)
        },
        {
          shown: () => {
            clear()
            resolve(true)
          },
          refused: () => resolve(false)
        }
      )
    ) {
      clear()
      resolve(true)
    }
  })
}
