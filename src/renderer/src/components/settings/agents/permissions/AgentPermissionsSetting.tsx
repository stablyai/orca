import { Trans } from 'react-i18next'
import type { AgentPermissionMode } from '../../../../../../shared/agent-launch/permissions/tui-agent-permissions'
import { i18n } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { AgentPermissionModeMenu } from './AgentPermissionModeMenu'
import { agentPermissionModeLabel } from './agent-permission-mode-label'

type PresetMode = Exclude<AgentPermissionMode, 'mixed'>

export type AgentPermissionsSettingProps = {
  mode: AgentPermissionMode
  /** With Auto on: the combined mode of agents Auto doesn't cover. */
  nonAutoMode?: AgentPermissionMode
  /** Most common mode across agents, named when the global state is mixed. */
  majorityMode?: PresetMode | null
  autoAgentLabels?: readonly string[]
  onChange: (mode: PresetMode) => void
  /** Changes only agents Auto doesn't cover. */
  onChangeNonAuto?: (mode: 'manual' | 'yolo') => void
  autoSupported?: boolean
}

function SupportedAgentsTrigger({
  labels,
  children
}: {
  labels: readonly string[]
  children?: React.ReactNode
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="cursor-help rounded-sm underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" sideOffset={6}>
        {new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(labels)}
      </TooltipContent>
    </Tooltip>
  )
}

function AgentPermissionsDescription({
  mode,
  majorityMode,
  autoAgentLabels
}: AgentPermissionsSettingProps): React.ReactNode {
  const t = useTranslate()
  if (mode === 'auto') {
    return (
      <Trans
        i18n={i18n}
        defaults={t(
          'settings.agents.permissionsAutoDescription',
          '<agents>Supported agents</agents> approve safe actions on their own.'
        )}
        components={{ agents: <SupportedAgentsTrigger labels={autoAgentLabels ?? []} /> }}
      />
    )
  }
  if (mode === 'mixed') {
    return majorityMode
      ? t(
          'settings.agents.permissionsMixed',
          'Most agents use {{mode}}. Choosing a mode resets the marked exceptions, except custom arguments.',
          { mode: agentPermissionModeLabel(majorityMode, t) }
        )
      : t(
          'settings.agents.permissionsMixedNoMajority',
          'Agents use different settings. Choosing a mode applies to all.'
        )
  }
  return t(
    'settings.agents.permissionsDescription',
    'How much agents can do without asking you. Agents with custom launch arguments keep them.'
  )
}

export function AgentPermissionsSetting(props: AgentPermissionsSettingProps): React.JSX.Element {
  const t = useTranslate()
  const { mode, nonAutoMode, onChange, onChangeNonAuto, autoSupported = true } = props
  const title = t('auto.components.settings.AgentsPane.9f30095d49', 'Agent permissions')
  const showOthers = mode === 'auto' && onChangeNonAuto !== undefined
  return (
    <section className="flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1 space-y-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="text-xs text-muted-foreground">
          <AgentPermissionsDescription {...props} />
        </p>
        {!autoSupported ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.agents.autoUnsupported',
              'Approve for me needs a newer Kairo on this host.'
            )}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col items-end">
        <AgentPermissionModeMenu
          mode={mode}
          onChange={onChange}
          label={title}
          autoAvailable
          autoDisabled={!autoSupported}
        />
        {/* Keep mounted for animation; inert excludes hidden controls from focus and accessibility. */}
        <div
          inert={!showOthers}
          aria-hidden={!showOthers}
          className={cn(
            'grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none',
            showOthers ? 'grid-rows-[1fr]' : 'grid-rows-[0fr] delay-100'
          )}
        >
          <div className="min-h-0 overflow-hidden">
            {/* Fade after opening and before closing so content never appears half-clipped. */}
            <div
              className={cn(
                'flex items-center gap-2 whitespace-nowrap pt-1.5 transition-[opacity,translate] ease-out motion-reduce:transition-none',
                showOthers
                  ? 'translate-y-0 opacity-100 delay-100 duration-150'
                  : '-translate-y-1 opacity-0 duration-100'
              )}
            >
              <span className="text-xs text-muted-foreground">
                {t('settings.agents.otherAgentsPermissions', 'Other agents')}
              </span>
              <AgentPermissionModeMenu
                mode={nonAutoMode ?? 'mixed'}
                onChange={(next) => {
                  if ((next === 'manual' || next === 'yolo') && onChangeNonAuto) {
                    onChangeNonAuto(next)
                  }
                }}
                label={t(
                  'settings.agents.otherAgentsPermissionsLabel',
                  'Permissions for other agents'
                )}
                autoAvailable={false}
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
