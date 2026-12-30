import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import { nativeChatPreferenceFor } from '../../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { Field, AUTOMATION_EDITOR_SECTION_LABEL_CLASS } from '../automation-page-parts'
import { automationDraftSurface } from './automation-launch-surface'
import type { AutomationDraft } from './AutomationEditorDialog'

export function AutomationSurfaceField({
  draft,
  settings,
  supported,
  onDraftChange
}: {
  draft: AutomationDraft
  settings: GlobalSettings | null
  supported: boolean | null
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (supported === false && draft.surface !== 'chat') {
    return <div className="mt-4 h-12.75" aria-hidden />
  }
  const defaultSurface = nativeChatPreferenceFor(settings, draft.agentId) ? 'chat' : 'terminal'
  const surfaces =
    defaultSurface === 'chat' ? (['terminal', 'chat'] as const) : (['chat', 'terminal'] as const)
  return (
    <Field
      className="mt-4 h-12.75"
      labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
      label={t('components.automations.openIn', 'Open in')}
    >
      <ToggleGroup
        role="radiogroup"
        aria-label={t('components.automations.openIn', 'Open in')}
        type="single"
        spacing={1}
        size="sm"
        variant="segmented-card"
        value={automationDraftSurface(draft, settings, supported)}
        disabled={supported === null}
        onValueChange={(surface) => {
          if (surface === 'chat' || surface === 'terminal') {
            onDraftChange((current) => ({ ...current, surface }))
          }
        }}
      >
        {surfaces.map((surface) => (
          <ToggleGroupItem
            role="radio"
            aria-checked={automationDraftSurface(draft, settings, supported) === surface}
            key={surface}
            value={surface}
            disabled={surface === 'chat' && supported !== true}
          >
            {surface === 'chat'
              ? t('components.automations.chat', 'Chat')
              : t('components.automations.terminal', 'Terminal')}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Field>
  )
}
