import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { HOST_COPY, hostCopyStatusRowCode } from '../../../../shared/host-copy/host-copy'
import type { SkillDiscoverySource } from '../../../../shared/skills/discovery/skills'
import { hostCopyDataCode, hostCopyDataParams } from '../../../../shared/host-copy/host-copy-error'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { antigravityHostCopyText } from '@/lib/host-copy/antigravity-host-copy-text'
import { branchSwitchHostCopyText } from '@/lib/host-copy/branch-switch-host-copy-text'
import { claudeHostCopyText } from '@/lib/host-copy/claude-host-copy-text'
import { orcaAccountRefusalText } from '@/lib/host-copy/orca-account-refusal-copy'
import { googleHostCopyText } from '#shared/google/google-host-copy-text'

/** A host's fixed sentence in the UI language; any other text is shown as the host sent it. */
export function hostCopyMessageText(message: string, t: Translate = translate): string {
  switch (message) {
    case HOST_COPY.transcriptUnavailable:
      return t('hostCopy.transcriptUnavailable', HOST_COPY.transcriptUnavailable)
    case HOST_COPY.mcpServerRemoved:
      return t('hostCopy.mcpServerRemoved', HOST_COPY.mcpServerRemoved)
    case HOST_COPY.commandNotStarted:
      return t('hostCopy.commandNotStarted', HOST_COPY.commandNotStarted)
    case HOST_COPY.chatCopyNoConversation:
      return t('auto.lib.nativeChatCliFork.noSavedConversation', HOST_COPY.chatCopyNoConversation)
    case HOST_COPY.chatCopySaveUnconfirmed:
      return t('hostCopy.chatCopySaveUnconfirmed', HOST_COPY.chatCopySaveUnconfirmed)
    case HOST_COPY.chatCopyNotOnHost:
      return t('hostCopy.chatCopyNotOnHost', HOST_COPY.chatCopyNotOnHost)
    case HOST_COPY.chatCopyAfterRewind:
      return t('hostCopy.chatCopyAfterRewind', HOST_COPY.chatCopyAfterRewind)
    default:
      return message
  }
}

/** A host's coded copy (an error code it sent beside its English) in the UI language; null for a
 *  code this reader doesn't know, so the caller shows the host's English. */
export function hostCopyCodeText(
  code: string | null | undefined,
  t: Translate = translate,
  params?: Record<string, string>
): string | null {
  if (!code) {
    return null
  }
  return (
    antigravityHostCopyText(code, t) ??
    branchSwitchHostCopyText(code, t, params) ??
    claudeHostCopyText(code, t, params) ??
    orcaAccountRefusalText(code, t, params) ??
    googleHostCopyText(code, t)
  )
}

/** A failed host call's words in the UI language: its `data.hostCopy` code when this reader knows it,
 *  else the message as the host sent it. */
export function hostRpcErrorText(error: Error, t: Translate = translate): string {
  const data = error instanceof RuntimeRpcCallError ? error.response.error.data : undefined
  return hostCopyCodeText(hostCopyDataCode(data), t, hostCopyDataParams(data)) ?? error.message
}

/** A host result's coded sentence in the UI language; no code or an unknown one keeps the host's English. */
export function hostCopyCodedText(
  code: string | undefined,
  english: string,
  t: Translate = translate
): string {
  switch (code) {
    case 'gitLabJobTraceHeadOmitted':
      return t('hostCopy.gitLabJobTraceHeadOmitted', HOST_COPY.gitLabJobTraceHeadOmitted)
    case 'kimiHookHandEdited':
      return t('hostCopy.kimiHookHandEdited', HOST_COPY.kimiHookHandEdited)
    case 'kimiHookUnfinishedConfig':
      return t('hostCopy.kimiHookUnfinishedConfig', HOST_COPY.kimiHookUnfinishedConfig)
    case 'gitAmInProgress':
      return t('hostCopy.gitAmInProgress', HOST_COPY.gitAmInProgress)
    case 'noMergeInProgress':
      return t('hostCopy.noMergeInProgress', HOST_COPY.noMergeInProgress)
    case 'rebaseStateChanged':
      return t('hostCopy.rebaseStateChanged', HOST_COPY.rebaseStateChanged)
    case 'workspacePortInvalidTarget':
      return t('hostCopy.workspacePortInvalidTarget', HOST_COPY.workspacePortInvalidTarget)
    case 'workspacePortCannotStopSelf':
      return t('hostCopy.workspacePortCannotStopSelf', HOST_COPY.workspacePortCannotStopSelf)
    case 'workspacePortOwnershipTimeout':
      return t('hostCopy.workspacePortOwnershipTimeout', HOST_COPY.workspacePortOwnershipTimeout)
    case 'workspacePortNotListening':
      return t('hostCopy.workspacePortNotListening', HOST_COPY.workspacePortNotListening)
    case 'workspacePortLocalOwnedOnly':
      return t('hostCopy.workspacePortLocalOwnedOnly', HOST_COPY.workspacePortLocalOwnedOnly)
    case 'workspacePortOwnershipChanged':
      return t('hostCopy.workspacePortOwnershipChanged', HOST_COPY.workspacePortOwnershipChanged)
    case 'workspacePortStopFailed':
      return t('hostCopy.workspacePortStopFailed', HOST_COPY.workspacePortStopFailed)
    case 'workspacePortHostMismatch':
      return t('hostCopy.workspacePortHostMismatch', HOST_COPY.workspacePortHostMismatch)
    case 'workspacePortSshStopUnsupported':
      return t(
        'hostCopy.workspacePortSshStopUnsupported',
        HOST_COPY.workspacePortSshStopUnsupported
      )
    case 'workspacePortNotOnServer':
      return t('hostCopy.workspacePortNotOnServer', HOST_COPY.workspacePortNotOnServer)
    case undefined:
    default:
      return english
  }
}

/** A status row's fixed sentence in the UI language; null for any other row, which keeps the host's text. */
export function hostCopyStatusRowText(
  row: { text: string; tone?: string; providerFrame?: unknown },
  t: Translate = translate
): string | null {
  switch (hostCopyStatusRowCode(row)) {
    case 'claudeUnrenderableContent':
      return t('hostCopy.claudeUnrenderableContent', HOST_COPY.claudeUnrenderableContent)
    case 'piDialogTooLarge':
      return t('hostCopy.piDialogTooLarge', HOST_COPY.piDialogTooLarge)
    case null:
      return null
  }
}

function param(source: SkillDiscoverySource, name: string): string | null {
  const value = source.labelParams?.[name]
  return typeof value === 'string' ? value : null
}

/** The source label in the UI language; an unknown code or a missing param keeps the host's English. */
export function skillSourceLabelText(
  source: SkillDiscoverySource,
  t: Translate = translate
): string {
  switch (source.labelCode) {
    case 'skillSourceRepo': {
      const name = param(source, 'name')
      return name === null
        ? source.label
        : t('hostCopy.skillSourceRepo', HOST_COPY.skillSourceRepo, { name })
    }
    case 'skillSourceClaudePlugin': {
      const plugin = param(source, 'plugin')
      return plugin === null
        ? source.label
        : t('hostCopy.skillSourceClaudePlugin', HOST_COPY.skillSourceClaudePlugin, { plugin })
    }
    case 'skillSourceAntigravityPlugin': {
      const plugin = param(source, 'plugin')
      return plugin === null
        ? source.label
        : t('hostCopy.skillSourceAntigravityPlugin', HOST_COPY.skillSourceAntigravityPlugin, {
            plugin
          })
    }
    case 'skillSourceClaudePlugins':
      return t('hostCopy.skillSourceClaudePlugins', HOST_COPY.skillSourceClaudePlugins)
    case undefined:
      return source.label
  }
  // A newer host's code this reader doesn't know.
  return source.label
}

/** English source label → UI-language label, for skills, which carry only their source's English label. */
export function skillSourceLabelsByEnglish(
  sources: readonly SkillDiscoverySource[] | undefined,
  t: Translate = translate
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>()
  for (const source of sources ?? []) {
    if (source.labelCode) {
      labels.set(source.label, skillSourceLabelText(source, t))
    }
  }
  return labels
}
