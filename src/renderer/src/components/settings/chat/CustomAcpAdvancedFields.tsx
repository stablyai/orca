import { useTranslate } from '@/i18n/use-translate'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import type { CustomAcpAgentFormState } from './custom-acp-agent-form'

export function CustomAcpAdvancedFields({
  baseId,
  form,
  setForm
}: {
  baseId: string
  form: CustomAcpAgentFormState
  setForm: React.Dispatch<React.SetStateAction<CustomAcpAgentFormState>>
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <div className="space-y-3 pt-2">
      <div className="space-y-1.5">
        <Label htmlFor={`${baseId}-icon-url`}>
          {t('settings.chat.customAcp.iconUrlLabel', 'Icon URL (optional)')}
        </Label>
        <Input
          id={`${baseId}-icon-url`}
          variant="code"
          value={form.iconUrl}
          onChange={(event) => setForm((prev) => ({ ...prev, iconUrl: event.target.value }))}
          placeholder={t(
            'settings.chat.customAcp.iconUrlPlaceholder',
            'https://example.com/icon.svg'
          )}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={`${baseId}-full-access-args`}>
          {t('settings.chat.customAcp.fullAccessArgsLabel', 'Full access arguments')}
        </Label>
        <Input
          id={`${baseId}-full-access-args`}
          variant="code"
          value={form.fullAccessArgsText}
          onChange={(event) =>
            setForm((prev) => ({ ...prev, fullAccessArgsText: event.target.value }))
          }
          placeholder={t('settings.chat.customAcp.fullAccessArgsPlaceholder', '--always-approve')}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
        />
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.chat.customAcp.fullAccessArgsHelp',
            'Optional extra flags appended when launching in Full access mode.'
          )}
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={`${baseId}-login-cmd`}>
          {t('settings.chat.customAcp.loginCommandLabel', 'Sign-in command')}
        </Label>
        <Input
          id={`${baseId}-login-cmd`}
          variant="code"
          value={form.loginCommandText}
          onChange={(event) =>
            setForm((prev) => ({ ...prev, loginCommandText: event.target.value }))
          }
          placeholder={t('settings.chat.customAcp.loginCommandPlaceholder', 'vibe login')}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
        />
      </div>

      <div className="space-y-1.5">
        <div className="text-xs font-medium text-foreground">
          {t(
            'settings.chat.customAcp.permissionModesLabel',
            'Agent-enforced ACP permission mode IDs (optional)'
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.chat.customAcp.permissionModesHelp',
            'Leave empty to let Orca handle ACP permission requests (Ask / Full access).'
          )}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Input
            variant="code"
            value={form.modeAsk}
            onChange={(event) => setForm((prev) => ({ ...prev, modeAsk: event.target.value }))}
            placeholder={t('settings.chat.customAcp.modeAskPlaceholder', 'Ask (e.g. default)')}
            aria-label={t('settings.chat.customAcp.modeAskAria', 'Ask mode ID')}
          />
          <Input
            variant="code"
            value={form.modeAcceptEdits}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, modeAcceptEdits: event.target.value }))
            }
            placeholder={t(
              'settings.chat.customAcp.modeAcceptEditsPlaceholder',
              'Accept edits (optional)'
            )}
            aria-label={t('settings.chat.customAcp.modeAcceptEditsAria', 'Accept edits mode ID')}
          />
          <Input
            variant="code"
            value={form.modeAuto}
            onChange={(event) => setForm((prev) => ({ ...prev, modeAuto: event.target.value }))}
            placeholder={t(
              'settings.chat.customAcp.modeAutoPlaceholder',
              'Approve for me (optional)'
            )}
            aria-label={t('settings.chat.customAcp.modeAutoAria', 'Auto mode ID')}
          />
          <Input
            variant="code"
            value={form.modeFullAccess}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, modeFullAccess: event.target.value }))
            }
            placeholder={t(
              'settings.chat.customAcp.modeFullAccessPlaceholder',
              'Full access (e.g. bypass)'
            )}
            aria-label={t('settings.chat.customAcp.modeFullAccessAria', 'Full access mode ID')}
          />
        </div>
      </div>
    </div>
  )
}
