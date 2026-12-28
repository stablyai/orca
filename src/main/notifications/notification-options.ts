import { formatAgentTypeLabel } from '../../shared/agent-status/presentation/agent-type-label'
import type { NotificationDispatchRequest } from '../../shared/notifications/notification-settings-types'
import {
  hasSlackMentionMarkup,
  transformWithPlainSlackMentions
} from '../../shared/connectors/slack-message-markup'
import { markdownPlainText } from '../../shared/markdown/markdown-plain-text'
import { isExactQuietMarker, quietBotResultText } from '../../shared/bot-quiet-result'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { englishTranslate, type CopyTranslate } from '#shared/i18n/english-translate'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-duration'
import {
  buildAgentFailureNotificationText,
  type NotificationTranslator
} from './agent-failure-notification-body'

const englishNotificationCopy: NotificationTranslator = (_key, fallback) => fallback

const NOTIFICATION_AGENT_LABEL_MAX_LENGTH = 40
const NOTIFICATION_TITLE_CONTEXT_MAX_LENGTH = 80
const NOTIFICATION_BODY_PREVIEW_MAX_LENGTH = 180
// Bound Markdown stripping on huge replies while leaving ample headroom before the 180-char cut.
const NOTIFICATION_MARKDOWN_SCAN_LIMIT = 4_096

export function buildNotificationOptions(
  args: NotificationDispatchRequest,
  translate: NotificationTranslator = englishNotificationCopy
): { title: string; body: string; silent?: boolean } {
  if (args.source === 'terminal-bell') {
    const attention = translate('notifications.bell.attentionRequested', 'Attention requested')
    const worktreeLabel = normalizeNotificationText(
      args.worktreeLabel,
      NOTIFICATION_TITLE_CONTEXT_MAX_LENGTH
    )
    const title = normalizeNotificationText(
      args.terminalTitle,
      NOTIFICATION_TITLE_CONTEXT_MAX_LENGTH
    )
    // Carry the pane title in the body unless it already names the workspace in the summary.
    const titleContext = worktreeLabel && title !== worktreeLabel ? title : ''
    return {
      title: fillNotificationPlaceholders(
        translate('notifications.bell.title', 'Bell in {{worktree}}'),
        { worktree: worktreeLabel || title || translateWorkspace(translate) }
      ),
      body: titleContext
        ? args.repoLabel
          ? `${args.repoLabel} · ${titleContext}`
          : titleContext
        : args.repoLabel
          ? `${args.repoLabel} · ${attention}`
          : attention
    }
  }

  if (args.source === 'long-running-command') {
    return buildLongRunningCommandNotificationOptions(args, translate)
  }

  if (args.source === 'test') {
    return {
      title: translate('notifications.test.title', 'Orca notifications are on'),
      body: translate('notifications.test.body', 'This is a test notification from Orca.')
    }
  }

  const richOptions = buildAgentTaskCompleteNotificationOptions(args, translate)
  if (richOptions) {
    return richOptions
  }

  return buildAgentTaskCompleteFallbackNotificationOptions(args, translate)
}

function buildLongRunningCommandNotificationOptions(
  args: NotificationDispatchRequest,
  translate: NotificationTranslator
): { title: string; body: string } {
  const t: CopyTranslate = (key, fallback, values) =>
    englishTranslate(key, translate(key, fallback), values)
  const duration = formatNativeChatDuration((args.commandDurationMs ?? 0) / 1000, t)
  const title = normalizeNotificationText(args.terminalTitle, NOTIFICATION_TITLE_CONTEXT_MAX_LENGTH)
  const status =
    typeof args.commandExitCode === 'number'
      ? t(
          'notifications.longRunningCommand.finishedWithExit',
          'Command finished (exit {{exitCode}}) after {{duration}}',
          { exitCode: args.commandExitCode, duration }
        )
      : t('notifications.longRunningCommand.finished', 'Command finished after {{duration}}', {
          duration
        })
  return {
    title: formatNotificationWorktreeContext(args, translate),
    body: title ? `${title} · ${status}` : status
  }
}

/** True only when `buildNotificationOptions` can rewrite Slack mention tokens in `agentLastAssistantMessage`. */
export function notificationNeedsSlackReplyCheck(args: NotificationDispatchRequest): boolean {
  return (
    args.source === 'agent-task-complete' &&
    !args.agentRepliesInSlack &&
    Boolean(
      args.agentLastAssistantMessage && hasSlackMentionMarkup(args.agentLastAssistantMessage)
    ) &&
    agentFailureSentence(args) === null
  )
}

function translateWorkspace(translate: NotificationTranslator): string {
  return translate('notifications.workspaceFallback', 'workspace')
}

// Fill after translating: headless, pre-init and wrapped translators only map keys to templates.
function fillNotificationPlaceholders(
  template: string,
  values: Record<string, string | undefined>
): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (placeholder, name: string) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined
    return value !== undefined ? value : placeholder
  })
}

function buildAgentTaskCompleteNotificationOptions(
  args: NotificationDispatchRequest,
  translate: NotificationTranslator
): { title: string; body: string } | null {
  if (!hasAgentNotificationSnapshot(args)) {
    return null
  }

  const agentLabel = formatAgentTypeLabel(
    normalizeNotificationText(args.agentType, NOTIFICATION_AGENT_LABEL_MAX_LENGTH),
    translate('notifications.agentFallback', 'Agent')
  )
  const worktreeContext = formatNotificationWorktreeContext(args, translate)
  const statusText = formatAgentNotificationStatusText(args, translate)

  return {
    title: `${worktreeContext} - ${agentLabel} ${statusText}`,
    body:
      buildAgentTaskCompleteRichBody(args, translate) ??
      fillNotificationPlaceholders(
        translate('notifications.agentTaskComplete.fallbackBody', '{{agentLabel}} {{statusText}}.'),
        { agentLabel, statusText }
      )
  }
}

// Announce finished only for proved terminal state or an expired snapshot's completion signal (#4375).
function formatAgentNotificationStatusText(
  args: NotificationDispatchRequest,
  translate: NotificationTranslator
): string {
  if (args.agentState === 'blocked' || args.agentState === 'waiting') {
    return translate('notifications.agentStatus.needsInput', 'needs input')
  }
  if (args.agentState === 'working') {
    return translate('notifications.agentStatus.working', 'working')
  }
  if (args.agentState !== 'done') {
    return translate('notifications.agentStatus.finished', 'finished')
  }
  switch (args.agentTurnOutcome) {
    // A turn cut short by anything but the user is a fault, as a failure is.
    case 'failure':
    case 'interruption':
      return translate('notifications.agentStatus.failed', 'failed')
    // User stops, supersession and unproved endings must not read as finished.
    case 'cancellation':
    case 'superseded':
    case 'unconfirmed':
      return translate('notifications.agentStatus.stopped', 'stopped')
    case 'success':
    case undefined:
      return translate('notifications.agentStatus.finished', 'finished')
  }
}

function formatNotificationWorktreeContext(
  args: NotificationDispatchRequest,
  translate: NotificationTranslator
): string {
  const worktreeLabel = normalizeNotificationText(
    args.worktreeLabel,
    NOTIFICATION_TITLE_CONTEXT_MAX_LENGTH
  )
  const repoLabel = normalizeNotificationText(args.repoLabel, NOTIFICATION_TITLE_CONTEXT_MAX_LENGTH)
  if (repoLabel && worktreeLabel) {
    return normalizeNotificationText(
      `${repoLabel} / ${worktreeLabel}`,
      NOTIFICATION_TITLE_CONTEXT_MAX_LENGTH
    )
  }
  return worktreeLabel || repoLabel || translateWorkspace(translate)
}

function hasAgentNotificationSnapshot(args: NotificationDispatchRequest): boolean {
  return Boolean(
    args.agentType ||
    args.agentState ||
    args.agentPrompt ||
    args.agentToolName ||
    args.agentToolInput ||
    args.agentLastAssistantMessage ||
    args.agentTurnOutcome !== undefined
  )
}

function buildAgentTaskCompleteRichBody(
  args: NotificationDispatchRequest,
  translate: NotificationTranslator
): string | null {
  const failure = agentFailureSentence(args, translate)
  if (failure) {
    return failure
  }
  const pending = buildAgentPendingBody(args, translate)
  if (pending !== undefined) {
    return pending
  }
  const rawReply = args.agentLastAssistantMessage?.trim()
  if (rawReply) {
    const reply = args.agentBotSession
      ? quietBotResultText(rawReply).trim()
      : isExactQuietMarker(rawReply)
        ? ''
        : rawReply
    if (!reply) {
      return null
    }
    const bounded = sliceAtCodeUnitLimit(reply, NOTIFICATION_MARKDOWN_SCAN_LIMIT)
    const plain = args.agentRepliesInSlack
      ? transformWithPlainSlackMentions(bounded, markdownPlainText)
      : markdownPlainText(bounded)
    // Markup-only replies (e.g. a horizontal rule) fall back to the status line, not an older tool call.
    return normalizeNotificationText(plain, NOTIFICATION_BODY_PREVIEW_MAX_LENGTH) || null
  }
  return buildAgentToolBody(args.agentToolName, args.agentToolInput, translate)
}

function buildAgentPendingBody(
  args: NotificationDispatchRequest,
  translate: NotificationTranslator
): string | null | undefined {
  const pending = args.agentPendingPrompt
  if (!pending) {
    return undefined
  }
  if ('question' in pending) {
    const raw = pending.question?.trim()
    return raw
      ? normalizeNotificationText(
          markdownPlainText(sliceAtCodeUnitLimit(raw, NOTIFICATION_MARKDOWN_SCAN_LIMIT)),
          NOTIFICATION_BODY_PREVIEW_MAX_LENGTH
        ) || null
      : undefined
  }
  return buildAgentToolBody(args.agentToolName, args.agentToolInput, translate) ?? undefined
}

function buildAgentToolBody(
  rawToolName: string | undefined,
  rawToolInput: string | undefined,
  translate: NotificationTranslator
): string | null {
  const toolName = normalizeNotificationText(rawToolName, 60)
  const toolInput = normalizeNotificationText(rawToolInput, NOTIFICATION_BODY_PREVIEW_MAX_LENGTH)
  if (toolName && toolInput) {
    return fillNotificationPlaceholders(
      translate('notifications.agentTool.usingWithInput', 'Using {{tool}}: {{input}}'),
      { tool: toolName, input: toolInput }
    )
  }
  if (toolName) {
    return fillNotificationPlaceholders(
      translate('notifications.agentTool.using', 'Using {{tool}}'),
      { tool: toolName }
    )
  }
  if (toolInput) {
    return fillNotificationPlaceholders(
      translate('notifications.agentTool.input', 'Tool input: {{input}}'),
      { input: toolInput }
    )
  }

  return null
}

function agentFailureSentence(
  args: NotificationDispatchRequest,
  translate: NotificationTranslator = englishNotificationCopy
): string | null {
  const text = buildAgentFailureNotificationText(
    args,
    translate,
    translate === englishNotificationCopy,
    fillNotificationPlaceholders
  )
  return text ? normalizeNotificationText(text, NOTIFICATION_BODY_PREVIEW_MAX_LENGTH) || null : null
}

function buildAgentTaskCompleteFallbackNotificationOptions(
  args: NotificationDispatchRequest,
  translate: NotificationTranslator
): { title: string; body: string } {
  return {
    title: fillNotificationPlaceholders(
      translate('notifications.taskComplete.title', 'Task complete in {{worktree}}'),
      { worktree: args.worktreeLabel ?? translateWorkspace(translate) }
    ),
    body: args.repoLabel
      ? `${args.repoLabel}${args.terminalTitle ? ` · ${args.terminalTitle}` : ''}`
      : (args.terminalTitle ??
        translate('notifications.taskComplete.body', 'A coding agent finished working.'))
  }
}

function normalizeNotificationText(value: string | null | undefined, maxLength: number): string {
  const normalized = value?.replace(/\s+/g, ' ').trim() ?? ''
  return normalized.length <= maxLength
    ? normalized
    : `${sliceAtCodeUnitLimit(normalized, maxLength - 1)}…`
}
