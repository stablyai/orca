import type { IncomingMessage, ServerResponse } from 'node:http'
import { translateCustomStatusHookBody } from '#shared/agent-hook-listener/custom-status-hook'
import { mergeAgentHookRequestHeaders } from '#shared/agent-hook-listener/hook-envelope'
import { HOOK_REQUEST_SLOWLORIS_MS } from '#shared/agent-hook-listener/listener-limits'
import { CLAUDE_AGENT_VIEW_PATH } from '#shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { readRequestBody } from '#shared/agent-hook-listener/request-body'
import {
  type CustomHookRoute,
  hookPathname,
  resolveCustomHookRoute,
  resolveHookSource
} from '#shared/agent-hook-listener/source-routing'
import type { AgentHookAttributionDiagnostics } from '#shared/agent-hook-listener/state/agent-hook-attribution-diagnostics'
import {
  type AgentHookSource,
  isAgentHookSource
} from '#shared/agent-hook-listener/transport/agent-hook-relay'
import type { createHookTransportInterferenceTracker } from '#shared/agent-hook-listener/transport/agent-hook-transport-interference'
import { OPENCODE_STARTUP_PROMPT_CLAIM_PATH } from '#shared/agent-launch/startup/opencode-startup-prompt'
import {
  CLAUDE_STATUSLINE_PATHNAME,
  readClaudeStatusLineForm
} from '#shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { isAgentHookLateStage } from '#shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import { respondAfterAgentToolPluginHooks } from '../../tool-events/agent-tool-plugin-hooks'
import type { ClaudePermissionHookHolds } from '../claude/claude-permission-hook-hold'
import type { ClaudeTypingDeviceContext } from '../claude/claude-typing-device-context'
import type { PaneClaudeAgentViews } from '../claude/pane-claude-agent-views'
import { readWindowsHookAgentProcess } from '../exits/windows-hook-agent-process'
import type { ClaudeStatusLineIngest } from '../ingest/claude-statusline-ingest'
import { trackEmptyPaneKeyHook } from '../ingest/empty-pane-key-telemetry'
import type { HookOwnerChecks } from '../ingest/hook-owner-checks'
import type { HookTranscriptPrefetch } from '../ingest/hook-transcript-prefetch'
import type { LocalHookAdmission } from '../ingest/local-hook-admission'
import type { LocalHookIngest } from '../ingest/local-hook-ingest'
import type { NormalizedLocalHook } from '../ingest/normalized-local-hook'
import type { TmuxPaneStatus } from '../ingest/tmux-pane-status'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { LateHookReport, StatusSubscribers } from '../rows/status-subscribers'
import { respondToHookRequestError } from './hook-request-error'
import type { HookServerRun } from './hook-server-run'
import type { StatusHookOwner } from './status-hook-owner'

export const HOOK_LATE_PATH = '/hook-late' as const

/** Answers one HTTP request to the hook server: a hook post, Claude's status line or agent view,
 *  or OpenCode's startup-prompt claim. */
export class HookRequestHandler {
  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'state'>
      run: Pick<HookServerRun, 'acceptsToken' | 'hooksFence'>
      owner: Pick<StatusHookOwner, 'load'>
      aliases: Pick<PaneKeyAliases, 'normalizeHookBody'>
      localHooks: Pick<LocalHookAdmission, 'filter' | 'accepts' | 'acceptsClaudeRoute'>
      subscribers: Pick<StatusSubscribers, 'claimStartupPrompt' | 'emitLateHook'>
      claudeViews: Pick<PaneClaudeAgentViews, 'bridge' | 'mayGoQuiet'>
      claudeStatusLine: Pick<ClaudeStatusLineIngest, 'ingest'>
      claudePermissionHooks: Pick<ClaudePermissionHookHolds, 'hold'>
      claudeTypingDevice: Pick<ClaudeTypingDeviceContext, 'answer'>
      tmuxStatus: Pick<TmuxPaneStatus, 'ingest'>
      ownerChecks: Pick<HookOwnerChecks, 'check'>
      transcriptPrefetch: Pick<HookTranscriptPrefetch, 'prefetchLive'>
      localHookIngest: Pick<LocalHookIngest, 'ingest'>
      attributionDiagnostics: AgentHookAttributionDiagnostics
      transportInterference: Pick<
        ReturnType<typeof createHookTransportInterferenceTracker>,
        'record'
      >
    }
  ) {}

  /** `isCurrent` answers false once the server that took the request stopped. */
  async handle(req: IncomingMessage, res: ServerResponse, isCurrent: () => boolean): Promise<void> {
    if (req.method !== 'POST') {
      respond(res, 404)
      return
    }
    if (!this.parts.run.acceptsToken(req.headers['x-orca-agent-hook-token'])) {
      respond(res, 403)
      return
    }
    // A refusal makes retained plugins retry disabled events after re-enable.
    const disabledHookStatus = this.parts.localHooks.filter ? 204 : 404
    const hooksCurrent = this.parts.run.hooksFence()
    const live = () => isCurrent() && hooksCurrent()
    // Track our slowloris timeout so it cannot count as external transport interference.
    let destroyedBySlowlorisCap = false
    req.setTimeout(HOOK_REQUEST_SLOWLORIS_MS, () => {
      destroyedBySlowlorisCap = true
      req.destroy()
    })
    const pathname = hookPathname(req.url)
    try {
      const body = await readRequestBody(req)
      if (!isCurrent()) {
        respond(res, 204)
        return
      }
      if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
        this.answerStartupPromptClaim(res, body)
        return
      }
      if (!live()) {
        respond(res, disabledHookStatus)
        return
      }
      if (pathname === HOOK_LATE_PATH) {
        this.answerHookLate(res, body)
        return
      }
      if (pathname === CLAUDE_AGENT_VIEW_PATH && this.parts.localHooks.acceptsClaudeRoute(body)) {
        await this.answerClaudeAgentView(res, body)
        return
      }
      await this.parts.owner.load()
      if (!live()) {
        respond(res, disabledHookStatus)
        return
      }
      if (pathname === CLAUDE_STATUSLINE_PATHNAME) {
        const form =
          this.parts.localHooks.acceptsClaudeRoute(body) && readClaudeStatusLineForm(body)
        if (form) {
          this.parts.claudeStatusLine.ingest(form)
        }
        respond(res, 204)
        return
      }
      const customRoute = resolveCustomHookRoute(pathname)
      const source = resolveHookSource(pathname) ?? customRoute?.source ?? null
      if (!source) {
        respond(res, 404)
        return
      }
      await this.answerHook(req, res, source, body, live, customRoute)
    } catch (error) {
      respondToHookRequestError({
        error,
        req,
        res,
        pathname,
        destroyedBySlowlorisCap,
        transportInterference: this.parts.transportInterference
      })
    }
  }

  private answerHookLate(res: ServerResponse, body: unknown): void {
    const report = parseLateHookReport(body)
    if (report && this.parts.localHooks.accepts(report.agent, null)) {
      this.parts.subscribers.emitLateHook(report)
    }
    respond(res, 204)
  }

  private answerStartupPromptClaim(res: ServerResponse, body: unknown): void {
    res.writeHead(200, { 'content-type': 'application/json' })
    const claim = this.parts.subscribers.claimStartupPrompt(body)
    res.end(
      JSON.stringify({
        allowed: claim === true,
        ...(claim === 'pending' ? { pending: true } : {})
      })
    )
  }

  private async answerClaudeAgentView(res: ServerResponse, body: unknown): Promise<void> {
    const { bridge } = this.parts.claudeViews
    const { durable, observed, ...reply } = bridge.receive(body, {
      sameMachine: this.parts.claudeViews.mayGoQuiet(body)
    })
    // Acknowledged only once saved, so a quit before the save cannot strand an idle Claude;
    // without the flag the mod registers again and keeps checking in.
    const saved = (durable || observed) && (await bridge.saved())
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(saved ? { ...reply, durable, observed } : reply))
  }

  private async answerHook(
    req: IncomingMessage,
    res: ServerResponse,
    source: AgentHookSource,
    body: unknown,
    live: () => boolean,
    customRoute?: CustomHookRoute | null
  ): Promise<void> {
    const agentTypeOverride = customRoute?.agentId
    const translateStatusPayload = customRoute?.translateStatusPayload
    const harness = customRoute?.harness
    const hookBody = readWindowsHookAgentProcess(mergeAgentHookRequestHeaders(body, req.headers))
    trackEmptyPaneKeyHook(hookBody, this.parts.attributionDiagnostics)
    const normalizedAliased = this.parts.aliases.normalizeHookBody(hookBody)
    const aliasedBody = translateStatusPayload
      ? translateCustomStatusHookBody(normalizedAliased, {
          isTurnActive: (paneKey) => {
            const state = this.parts.rows.state.lastStatusByPaneKey.get(paneKey)?.payload.state
            return state === 'working' || state === 'waiting'
          }
        })
      : normalizedAliased
    if (await this.parts.tmuxStatus.ingest(source, aliasedBody)) {
      respond(res, 204)
      return
    }
    await this.parts.ownerChecks.check(source, aliasedBody, undefined, agentTypeOverride)
    // Why: rollout/transcript reads stay off the main thread; a slow AV open on Windows froze the window (#43539, #55044).
    const prefetch = await this.parts.transcriptPrefetch.prefetchLive(
      this.parts.rows.state,
      source,
      aliasedBody
    )
    let toolCallOwner: NormalizedLocalHook['event'] = null
    try {
      if (!live()) {
        respond(res, 204)
        return
      }
      toolCallOwner = prefetch
        ? prefetch.run(() =>
            this.parts.localHookIngest.ingest(source, aliasedBody, agentTypeOverride, harness)
          )
        : this.parts.localHookIngest.ingest(source, aliasedBody, agentTypeOverride, harness)
    } finally {
      prefetch?.release()
    }
    // A worker's PermissionRequest waits for its coordinator's or person's answer.
    if (
      toolCallOwner &&
      source === 'claude' &&
      this.parts.claudePermissionHooks.hold(req, res, toolCallOwner)
    ) {
      return
    }
    const promptContext =
      toolCallOwner && source === 'claude'
        ? this.parts.claudeTypingDevice.answer(req.headers, toolCallOwner)
        : null
    if (promptContext) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(promptContext)
      return
    }
    // Plugins see only calls status accepted, so a fenced or reused pane's old agent is skipped.
    await respondAfterAgentToolPluginHooks(res, source, aliasedBody, req.headers, toolCallOwner)
  }
}

function parseLateHookReport(body: unknown): LateHookReport | null {
  if (!body || typeof body !== 'object') {
    return null
  }
  const agent: unknown = Reflect.get(body, 'agent')
  const stage: unknown = Reflect.get(body, 'stage')
  if (!isAgentHookSource(agent) || !isAgentHookLateStage(stage)) {
    return null
  }
  return { agent, stage }
}

function respond(res: ServerResponse, status: number): void {
  res.writeHead(status)
  res.end()
}
