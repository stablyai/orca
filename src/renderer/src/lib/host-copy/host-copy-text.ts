import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  HOST_COPY,
  hostCopyStatusRowCode,
  type McpSaveNotice
} from '../../../../shared/host-copy/host-copy'
import type { SkillDiscoverySource } from '../../../../shared/skills/discovery/skills'
import { hostCopyDataCode } from '../../../../shared/host-copy/host-copy-error'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { antigravityHostCopyText } from '@/components/settings/accounts/antigravity-host-copy-text'
import { orcaAccountRefusalText } from '@/components/orca-profiles/orca-account-refusal-copy'
import { googleHostCopyText } from '@/components/bots/google/google-host-copy-text'

/** A host's fixed sentence in the UI language; any other text is shown as the host sent it. */
export function hostCopyMessageText(
  message: string,
  t: Translate = translate,
  notice?: McpSaveNotice
): string {
  if (notice) {
    const params = { detail: notice.detail }
    switch (notice.code) {
      case 'mcpSettingSaved':
        return t('hostCopy.mcpSettingSaved', HOST_COPY.mcpSettingSaved, params).trim()
      case 'mcpSourceSettingSaved':
        return t('hostCopy.mcpSourceSettingSaved', HOST_COPY.mcpSourceSettingSaved, params).trim()
    }
  }
  switch (message) {
    case HOST_COPY.transcriptUnavailable:
      return t('hostCopy.transcriptUnavailable', HOST_COPY.transcriptUnavailable)
    case HOST_COPY.mcpServerRemoved:
      return t('hostCopy.mcpServerRemoved', HOST_COPY.mcpServerRemoved)
    case HOST_COPY.commandNotStarted:
      return t('hostCopy.commandNotStarted', HOST_COPY.commandNotStarted)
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
    orcaAccountRefusalText(code, t, params) ??
    googleHostCopyText(code, t)
  )
}

/** A failed host call's words in the UI language: its `data.hostCopy` code when this reader knows it,
 *  else the message as the host sent it. */
export function hostRpcErrorText(error: Error, t: Translate = translate): string {
  const data = error instanceof RuntimeRpcCallError ? error.response.error.data : undefined
  return hostCopyCodeText(hostCopyDataCode(data), t) ?? error.message
}

/** A host result's coded sentence in the UI language; no code or an unknown one keeps the host's English. */
export function hostCopyCodedText(
  code: string | undefined,
  english: string,
  t: Translate = translate
): string {
  switch (code) {
    case 'gitAmInProgress':
      return t('hostCopy.gitAmInProgress', HOST_COPY.gitAmInProgress)
    case 'noMergeInProgress':
      return t('hostCopy.noMergeInProgress', HOST_COPY.noMergeInProgress)
    case 'rebaseStateChanged':
      return t('hostCopy.rebaseStateChanged', HOST_COPY.rebaseStateChanged)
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
