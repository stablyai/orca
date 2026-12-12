import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { AlertCircle, Loader2 } from 'lucide-react'
import { Trans } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { agentCliProductName } from '@/components/agent-cli-update/agent-cli-product-name'
import { copyAgentCliUpdateCommand } from '@/components/status-bar/updates/AgentCliUpdateList'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { compareAppVersions } from '../../../../../../../shared/app-lifecycle/identity/app-version'
import type { AgentCliModelRequirement } from '../../../../../../../shared/agent-launch/installation/agent-cli-update'
import type { SessionOptionsCliUpdate } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  nativeChatModelSearchMatcher,
  nativeChatModelSearchText
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-model-search'

const COPIED_MS = 1200

export type ResolvedModelCliUpdatePrompt = {
  kind: 'update' | 'channel-lag'
  models: readonly AgentCliModelRequirement[]
  requiredVersion: string
  channelLatestVersion?: string
  switchCommand?: string
}

/** Resolves unlisted required model(s) matching `query` for the inline prompt, or null when none match. */
export function resolveModelCliUpdatePrompt(
  cliUpdate: SessionOptionsCliUpdate | undefined,
  listedIds: ReadonlySet<string>,
  query: string
): ResolvedModelCliUpdatePrompt | null {
  if (!cliUpdate) {
    return null
  }
  const match = nativeChatModelSearchMatcher(query)
  const pick = (list: readonly AgentCliModelRequirement[]) =>
    list.filter(
      (m) => !listedIds.has(m.id) && (!match || match(nativeChatModelSearchText([m.id, m.name])))
    )
  const max = (list: readonly AgentCliModelRequirement[]) =>
    list.reduce(
      (a, b) => (compareAppVersions(b.minVersion, a) > 0 ? b.minVersion : a),
      list[0].minVersion
    )
  const reachable = pick(cliUpdate.models)
  if (reachable.length > 0) {
    return { kind: 'update', models: reachable, requiredVersion: max(reachable) }
  }
  const lag = cliUpdate.channelLag
  const lagged = lag ? pick(lag.models) : []
  return lag && lagged.length > 0
    ? {
        kind: 'channel-lag',
        models: lagged,
        requiredVersion: max(lagged),
        channelLatestVersion: lag.channelLatestVersion,
        ...(lag.switchCommand ? { switchCommand: lag.switchCommand } : {})
      }
    : null
}

/** Single concise inline prompt strip below the model list for models gated on a newer CLI. */
export function NativeChatModelCliUpdatePrompt(props: {
  match: ResolvedModelCliUpdatePrompt
  cliUpdate: SessionOptionsCliUpdate
}): React.JSX.Element {
  const { match, cliUpdate } = props
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const copyGen = useRef(0)
  const product =
    cliUpdate.agent === 'codex'
      ? t('agentCliUpdate.codexShortProduct', 'Codex')
      : agentCliProductName(cliUpdate.agent, t, 'short')

  const lag = match.kind === 'channel-lag'
  const extra = match.models.length - 1
  const version = match.requiredVersion
  const manual = !lag && !cliUpdate.runnable ? cliUpdate.manual : null
  const copyCmd = lag ? match.switchCommand : manual && 'command' in manual ? manual.command : null
  const openUrl = manual && 'url' in manual ? manual.url : null
  useEffect(() => {
    copyGen.current += 1
    setCopied(false)
    clearTimeout(timer.current)
    return () => {
      copyGen.current += 1
      clearTimeout(timer.current)
    }
  }, [copyCmd])
  const failed = cliUpdate.phase === 'failed'
  const running = cliUpdate.phase === 'running'
  const runnable = !copyCmd && !openUrl && !lag && cliUpdate.runnable
  const actionLabel = copyCmd
    ? copied
      ? t('agentCliUpdate.copied', 'Copied')
      : t('agentCliUpdate.copyCommand', 'Copy')
    : openUrl
      ? t('agentCliUpdate.open', 'Open')
      : failed
        ? t('agentCliUpdate.failedButton', 'Update failed')
        : running
          ? t('agentCliUpdate.updating', 'Updating…')
          : t('agentCliUpdate.update', 'Update')
  const failedAria =
    runnable && failed
      ? t(
          'agentCliUpdate.failedOpenDetailsLabel',
          'Update failed for {{product}}: view error details',
          { product }
        )
      : undefined
  const onAction = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    if (copyCmd) {
      const gen = ++copyGen.current
      void copyAgentCliUpdateCommand(copyCmd, t, { announce: false }).then((ok) => {
        if (!ok || copyGen.current !== gen) {
          return
        }
        setCopied(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), COPIED_MS)
      })
    } else if (openUrl) {
      openAppHttpLink(openUrl, { event: e })
    } else if (failed) {
      cliUpdate.openFailure()
    } else {
      cliUpdate.start()
    }
  }

  const defaults =
    extra > 0
      ? t(
          'agentCliUpdate.modelPromptMultiple',
          'Update {{product}} to v{{version}}+ for <model>{{model}}</model> +{{more}}'
        )
      : t(
          'agentCliUpdate.modelPromptSingle',
          'Update {{product}} to v{{version}}+ for <model>{{model}}</model>'
        )
  const copy = lag ? (
    match.switchCommand ? (
      t(
        'agentCliUpdate.modelPromptHomebrewLatest',
        'Needs {{product}} v{{version}}+ (Homebrew @latest)',
        { product, version }
      )
    ) : (
      t(
        'agentCliUpdate.modelPromptChannelLag',
        'Needs {{product}} v{{version}}+ (channel has v{{latest}})',
        { product, version, latest: match.channelLatestVersion ?? '' }
      )
    )
  ) : (
    <Trans
      i18n={i18n}
      defaults={defaults}
      values={{ product, version, model: match.models[0].name, more: extra }}
      components={{ model: <span className="whitespace-nowrap" /> }}
    />
  )
  const icon =
    runnable && failed ? (
      <AlertCircle />
    ) : runnable && running ? (
      <Loader2 className="animate-spin motion-reduce:animate-none" />
    ) : null

  return (
    <div
      className="mx-1 mt-1 mb-1 flex items-center gap-2 rounded-md bg-muted/40 px-2.5 py-2"
      data-cli-update-prompt={cliUpdate.agent}
    >
      <span
        className="min-w-0 flex-1 text-xs leading-snug text-muted-foreground"
        title={extra > 0 || lag ? match.models.map((m) => m.name).join(', ') : undefined}
      >
        {copy}
      </span>
      {copyCmd || openUrl || runnable ? (
        <Button
          type="button"
          variant={runnable && failed ? 'ghost-destructive' : 'outline'}
          size="xs"
          className="shrink-0"
          disabled={runnable && running}
          aria-label={failedAria}
          onClick={onAction}
        >
          {icon}
          <span aria-live={copyCmd || (runnable && running) ? 'polite' : undefined}>
            {actionLabel}
          </span>
        </Button>
      ) : null}
    </div>
  )
}
