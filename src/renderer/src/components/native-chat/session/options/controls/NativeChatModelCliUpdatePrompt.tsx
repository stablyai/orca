import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { CircleAlert, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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

/** Resolves unlisted required model(s) matching `query` for the in-list section, or null when none match. */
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
  // One heading names one version, so only the models that need exactly it sit under it.
  const atFloor = (list: readonly AgentCliModelRequirement[]) => {
    const requiredVersion = max(list)
    return { models: list.filter((m) => m.minVersion === requiredVersion), requiredVersion }
  }
  const reachable = pick(cliUpdate.models)
  if (reachable.length > 0) {
    return { kind: 'update', ...atFloor(reachable) }
  }
  const lag = cliUpdate.channelLag
  const lagged = lag ? pick(lag.models) : []
  return lag && lagged.length > 0
    ? {
        kind: 'channel-lag',
        ...atFloor(lagged),
        channelLatestVersion: lag.channelLatestVersion,
        ...(lag.switchCommand ? { switchCommand: lag.switchCommand } : {})
      }
    : null
}

/** Quiet in-list section at the top of a model list: one single-line header + muted non-selectable model rows. */
export function NativeChatModelCliUpdatePrompt(props: {
  match: ResolvedModelCliUpdatePrompt
  cliUpdate: SessionOptionsCliUpdate
  density?: 'model' | 'switcher'
}): React.JSX.Element {
  const { match, cliUpdate, density = 'model' } = props
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const copyGen = useRef(0)
  const product = agentCliProductName(cliUpdate.agent, t, 'short')

  const lag = match.kind === 'channel-lag'
  const version = match.requiredVersion
  const manual = !lag && !cliUpdate.runnable ? cliUpdate.manual : null
  const copyCmd = lag ? match.switchCommand : manual && 'command' in manual ? manual.command : null
  const openUrl = manual && 'url' in manual ? manual.url : null
  const failed = cliUpdate.phase === 'failed'
  const running = cliUpdate.phase === 'running'
  const runnable = !copyCmd && !openUrl && !lag && cliUpdate.runnable
  useEffect(() => {
    copyGen.current += 1
    setCopied(false)
    clearTimeout(timer.current)
    return () => {
      copyGen.current += 1
      clearTimeout(timer.current)
    }
  }, [copyCmd])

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
    } else {
      cliUpdate.start()
    }
  }

  const switchTarget = match.switchCommand?.trim().split(/\s+/).at(-1) ?? ''
  const heading = lag
    ? match.switchCommand
      ? t('agentCliUpdate.modelSectionSwitchTarget', 'Switch to {{target}}', {
          target: switchTarget
        })
      : t(
          'agentCliUpdate.modelSectionChannelLag',
          'Requires {{product}} {{version}}+ (channel v{{latest}})',
          { product, version, latest: match.channelLatestVersion ?? '' }
        )
    : t('agentCliUpdate.modelSectionRequires', 'Requires {{product}} {{version}}+', {
        product,
        version
      })
  const actionLabel = copyCmd
    ? copied
      ? t('agentCliUpdate.copied', 'Copied')
      : t('agentCliUpdate.copyCommand', 'Copy')
    : openUrl
      ? t('agentCliUpdate.open', 'Open')
      : failed
        ? t('agentCliUpdate.retry', 'Retry')
        : running
          ? t('agentCliUpdate.updating', 'Updating…')
          : t('agentCliUpdate.update', 'Update')
  const isSwitcher = density === 'switcher'

  const stopEnter = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Enter') {
      e.stopPropagation()
    }
  }
  const rowClass = isSwitcher
    ? 'flex h-9 items-center px-2.5 text-sm text-muted-foreground/65 select-none'
    : 'flex h-8 items-center rounded-md px-2 text-sm text-muted-foreground/65 select-none'

  return (
    <div
      className={isSwitcher ? 'pt-1 pb-2' : 'px-1 pt-1 pb-2'}
      data-cli-update-prompt={cliUpdate.agent}
    >
      <div
        className={`flex min-h-7 items-center justify-between gap-2 py-0.5 ${isSwitcher ? 'px-2.5' : 'px-2'}`}
      >
        <span
          className="min-w-0 flex-1 truncate text-2xs font-medium text-muted-foreground"
          title={heading}
        >
          {heading}
        </span>
        {copyCmd || openUrl || runnable ? (
          <span className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="xs-compact"
              className="shrink-0"
              disabled={runnable && running}
              onKeyDown={stopEnter}
              onClick={onAction}
            >
              {runnable && running ? (
                <Loader2 className="animate-spin motion-reduce:animate-none" />
              ) : null}
              <span aria-live={copyCmd || (runnable && running) ? 'polite' : undefined}>
                {actionLabel}
              </span>
            </Button>
            {runnable && failed ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-destructive"
                    size="icon-xs"
                    className="shrink-0"
                    aria-label={t('agentCliUpdate.failedChipLabel', 'Update failed: view error')}
                    onKeyDown={stopEnter}
                    onClick={(e) => {
                      e.stopPropagation()
                      cliUpdate.openFailure()
                    }}
                  >
                    <CircleAlert className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top">
                  {t('agentCliUpdate.failedChipTooltip', 'Update failed. Click to see details.')}
                </TooltipContent>
              </Tooltip>
            ) : null}
          </span>
        ) : null}
      </div>
      {manual && 'message' in manual ? (
        <p className={`pb-1 text-xs text-muted-foreground ${isSwitcher ? 'px-2.5' : 'px-2'}`}>
          {manual.message}
        </p>
      ) : null}
      {match.models.map((model) => (
        <div
          key={model.id}
          aria-disabled="true"
          data-cli-update-model={model.id}
          className={rowClass}
        >
          <span className="min-w-0 truncate">{model.name}</span>
        </div>
      ))}
    </div>
  )
}
