import type { ReactNode } from 'react'
import { Check, Circle, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  IntegrationStatusPill,
  type IntegrationStatusTone
} from '@/components/integrations/presentation/integration-status-pill'
import {
  TASK_PROVIDER_SETUP_STATUS_TONE,
  getTaskProviderCompletedSteps,
  getTaskProviderSetupStatus,
  isTaskProviderChecking,
  type TaskProviderReadiness
} from '../../tasks/task-source-setup-state'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { SettingsGroup } from '../../section-layout/SettingsGroup'

/** The guide renders the skill row, so unlike other providers those facts are required. */
export type LinearSetupReadiness = TaskProviderReadiness & {
  skillInstalled: boolean
  skillChecking: boolean
  skillUnverifiable: boolean
}

type LinearAgentSkillGuideProps = {
  readiness: LinearSetupReadiness
  unreachableNote?: string | null
  writeBlockedNote?: string | null
  recheckingConnection?: boolean
  onOpenTaskSources: () => void
  onManageLinearAccess: () => void
  onRecheckConnection?: () => void
  renderSkillRow: (title: string, description: string) => ReactNode
}

function SetupStatusIcon({
  done,
  checking,
  unverifiable
}: {
  done: boolean
  checking: boolean
  unverifiable?: boolean
}): React.JSX.Element {
  // Reserve size-5 so status changes cannot shift the column.
  if (checking) {
    return (
      <span className="flex size-5 items-center justify-center text-muted-foreground">
        <Circle className="size-3.5 animate-pulse motion-reduce:animate-none" />
      </span>
    )
  }
  // Unverified scans prove neither completion nor failure; test before done/pending.
  if (unverifiable) {
    return (
      <span className="flex size-5 items-center justify-center rounded-full border border-border/70 text-muted-foreground">
        <TriangleAlert className="size-3" />
      </span>
    )
  }
  if (done) {
    return (
      <span className="flex size-5 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
        <Check className="size-3" />
      </span>
    )
  }
  return (
    <span className="flex size-5 items-center justify-center rounded-full border border-border/70 text-muted-foreground">
      <Circle className="size-2.5" />
    </span>
  )
}

type LinearSetupPill = { tone: IntegrationStatusTone; label: string; showCount: boolean }

function getLinearSetupPill(
  readiness: LinearSetupReadiness,
  t: Translate = translate
): LinearSetupPill {
  const { completed, total } = getTaskProviderCompletedSteps(readiness)
  // On the Linear page itself, checking/unavailable always outranks hidden-in-Tasks.
  if (isTaskProviderChecking(readiness)) {
    return {
      tone: TASK_PROVIDER_SETUP_STATUS_TONE.checking,
      label: t('auto.components.settings.LinearAgentSkillGuide.setupChecking', 'Checking…'),
      showCount: false
    }
  }
  if (readiness.unavailable) {
    return {
      tone: TASK_PROVIDER_SETUP_STATUS_TONE.unavailable,
      label: t('components.integrations.statusUnavailable', 'Unavailable'),
      showCount: false
    }
  }
  // Share card precedence so unverified skill status cannot outrank a confirmed unfinished step.
  const status = getTaskProviderSetupStatus(readiness)
  const tone = TASK_PROVIDER_SETUP_STATUS_TONE[status]
  if (status === 'ready') {
    return {
      tone,
      label: t('auto.components.settings.LinearAgentSkillGuide.setupReady', 'All set'),
      showCount: false
    }
  }
  // Report confirmed facts; unverifiable absence must not count as user failure.
  if (
    status === 'skill-unverified' ||
    (!readiness.visible && readiness.connected && readiness.skillUnverifiable)
  ) {
    return {
      tone: TASK_PROVIDER_SETUP_STATUS_TONE['skill-unverified'],
      label: t('auto.components.settings.LinearAgentSkillGuide.setupUnverified', 'Cannot verify'),
      showCount: true
    }
  }
  return {
    tone,
    label: t(
      'auto.components.settings.LinearAgentSkillGuide.setupProgress',
      '{{done}} of {{total}} ready',
      { done: completed, total }
    ),
    showCount: false
  }
}

export function LinearAgentSkillGuide({
  readiness,
  unreachableNote,
  writeBlockedNote,
  recheckingConnection = false,
  onOpenTaskSources,
  onManageLinearAccess,
  onRecheckConnection,
  renderSkillRow
}: LinearAgentSkillGuideProps): React.JSX.Element {
  const t = useTranslate()
  // Share arithmetic with Task Sources so both setup surfaces agree.
  const pill = getLinearSetupPill(readiness, t)
  const { completed, total } = getTaskProviderCompletedSteps(readiness)

  return (
    <SettingsGroup
      title={t('auto.components.settings.LinearAgentSkillGuide.setupTitle', 'Setup checklist')}
      description={t(
        'auto.components.settings.LinearAgentSkillGuide.setupBody',
        'All three are required for the full Tasks + agent loop. First-time path is also under Task Sources.'
      )}
      action={
        <span className="inline-flex items-center gap-2">
          <IntegrationStatusPill tone={pill.tone}>{pill.label}</IntegrationStatusPill>
          {pill.showCount ? (
            // Retain the confirmed count when the status label omits it.
            <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
              {`${completed}/${total}`}
            </span>
          ) : null}
        </span>
      }
    >
      <div className="divide-y divide-border">
        <div className="flex flex-wrap items-start gap-3 py-3">
          <div className="mt-0.5">
            <SetupStatusIcon
              done={readiness.connected}
              checking={readiness.checking}
              unverifiable={readiness.unavailable}
            />
          </div>
          <div className="min-w-0 grow basis-40 space-y-0.5">
            <p className="text-sm font-medium text-foreground">
              {t(
                'auto.components.settings.LinearAgentSkillGuide.setupConnectTitle',
                '1. Connect Linear'
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              {unreachableNote ??
                writeBlockedNote ??
                t(
                  'auto.components.settings.LinearAgentSkillGuide.setupConnectBody',
                  'Personal API key so Orca can list issues and open linked workspaces.'
                )}
            </p>
          </div>
          {readiness.unavailable && onRecheckConnection ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-auto shrink-0"
              disabled={recheckingConnection}
              onClick={onRecheckConnection}
            >
              {t('auto.components.settings.task.tracker.integration.cards.c90f2ef419', 'Re-check')}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              variant={readiness.connected ? 'outline' : 'default'}
              className="ml-auto shrink-0"
              disabled={!readiness.connected && (readiness.checking || writeBlockedNote != null)}
              onClick={onManageLinearAccess}
            >
              {readiness.connected
                ? t('auto.components.settings.LinearAgentSkillGuide.manageKeys', 'Manage keys')
                : t('auto.components.settings.LinearAgentSkillGuide.addAccess', 'Add access')}
            </Button>
          )}
        </div>

        <div className="flex items-start gap-3 py-3">
          <div className="mt-0.5">
            <SetupStatusIcon
              done={readiness.skillInstalled}
              checking={readiness.skillChecking}
              unverifiable={readiness.skillUnverifiable}
            />
          </div>
          <div className="min-w-0 flex-1">
            {renderSkillRow(
              t(
                'auto.components.settings.LinearAgentSkillGuide.setupSkillTitle',
                '2. Install the agent skill'
              ),
              t(
                'auto.components.settings.LinearAgentSkillGuide.setupSkillBody',
                'Agents use /orca-linear to triage issues, post updates, and link pull or merge requests.'
              )
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-start gap-3 py-3">
          <div className="mt-0.5">
            <SetupStatusIcon done={readiness.visible} checking={false} />
          </div>
          <div className="min-w-0 grow basis-40 space-y-0.5">
            <p className="text-sm font-medium text-foreground">
              {t(
                'auto.components.settings.LinearAgentSkillGuide.setupVisibleTitle',
                '3. Show Linear in Tasks'
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.LinearAgentSkillGuide.setupVisibleBody',
                'Keeps Linear in the Tasks source picker and sidebar shortcuts.'
              )}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant={readiness.visible ? 'outline' : 'default'}
            className="ml-auto shrink-0"
            onClick={onOpenTaskSources}
          >
            {t('auto.components.settings.LinearAgentSkillGuide.c5cd02806b', 'Task sources')}
          </Button>
        </div>
      </div>
    </SettingsGroup>
  )
}
