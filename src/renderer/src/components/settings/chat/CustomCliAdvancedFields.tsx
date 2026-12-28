import {
  CUSTOM_CLI_HOOK_PRESETS,
  CUSTOM_CLI_PROMPT_MODES
} from '#shared/agent-launch/custom-cli-agents'
import { useTranslate } from '@/i18n/use-translate'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import type { CustomCliAgentFormState } from './custom-cli-agent-form'

export function CustomCliAdvancedFields({
  baseId,
  derivedId,
  form,
  setForm
}: {
  baseId: string
  derivedId: string
  form: CustomCliAgentFormState
  setForm: React.Dispatch<React.SetStateAction<CustomCliAgentFormState>>
}): React.JSX.Element {
  const t = useTranslate()

  const hookHint =
    form.hookPreset === 'osc-7501'
      ? t(
          'settings.chat.customCli.hookHintOsc',
          'Emit OSC 7501 with app={{id}} to report live working/idle status to Orca.',
          { id: derivedId || 'my-agent' }
        )
      : form.hookPreset === 'http-status'
        ? t(
            'settings.chat.customCli.hookHintHttpStatus',
            'POST JSON { status: "working" | "waiting" | "done" | "stopped" | "error" } to http://127.0.0.1:$ORCA_AGENT_HOOK_PORT/hook/custom/status/{{id}}.',
            { id: derivedId || 'my-agent' }
          )
        : form.hookPreset === 'claude-hooks'
          ? t(
              'settings.chat.customCli.hookHintClaude',
              'Orca injects its Claude-compatible hook plugin and routes /hook/custom/claude/{{id}}.',
              { id: derivedId || 'my-agent' }
            )
          : form.hookPreset === 'pi-extension'
            ? t(
                'settings.chat.customCli.hookHintPi',
                'Orca installs its Pi status extension into PI_CODING_AGENT_DIR and routes /hook/custom/pi/{{id}}.',
                { id: derivedId || 'my-agent' }
              )
            : null

  return (
    <div className="space-y-3 pt-2">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-hook-preset`}>
            {t('settings.chat.customCli.hookPresetLabel', 'Status hooks')}
          </Label>
          <Select
            value={form.hookPreset}
            onValueChange={(value) => {
              const preset = CUSTOM_CLI_HOOK_PRESETS.find((item) => item === value)
              if (preset) {
                setForm((prev) => ({ ...prev, hookPreset: preset }))
              }
            }}
          >
            <SelectTrigger id={`${baseId}-hook-preset`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t('settings.chat.customCli.hookNone', 'None')}</SelectItem>
              <SelectItem value="osc-7501">
                {t('settings.chat.customCli.hookOsc', 'OSC 7501 terminal status')}
              </SelectItem>
              <SelectItem value="http-status">
                {t('settings.chat.customCli.hookHttpStatus', 'HTTP status webhook')}
              </SelectItem>
              <SelectItem value="claude-hooks">
                {t('settings.chat.customCli.hookClaude', 'Claude-compatible HTTP hooks')}
              </SelectItem>
              <SelectItem value="pi-extension">
                {t('settings.chat.customCli.hookPi', 'Pi-compatible extension')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-prompt-mode`}>
            {t('settings.chat.customCli.promptModeLabel', 'Prompt delivery')}
          </Label>
          <Select
            value={form.promptInjectionMode}
            onValueChange={(value) => {
              const mode = CUSTOM_CLI_PROMPT_MODES.find((item) => item === value)
              if (mode) {
                setForm((prev) => ({ ...prev, promptInjectionMode: mode }))
              }
            }}
          >
            <SelectTrigger id={`${baseId}-prompt-mode`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="stdin-after-start">
                {t('settings.chat.customCli.promptStdin', 'Paste after start')}
              </SelectItem>
              <SelectItem value="argv">
                {t('settings.chat.customCli.promptArgv', 'Positional argument')}
              </SelectItem>
              <SelectItem value="flag-prompt">
                {t('settings.chat.customCli.promptFlag', 'Prompt flag (e.g. -p)')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {hookHint ? <p className="text-xs text-muted-foreground">{hookHint}</p> : null}

      {form.promptInjectionMode === 'flag-prompt' ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-prompt-flag`}>
            {t('settings.chat.customCli.promptFlagInputLabel', 'Prompt flag')}
          </Label>
          <Input
            id={`${baseId}-prompt-flag`}
            variant="code"
            value={form.promptFlag}
            onChange={(event) => setForm((prev) => ({ ...prev, promptFlag: event.target.value }))}
            placeholder={t('settings.chat.customCli.promptFlagPlaceholder', '-p')}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-detect-cmd`}>
            {t('settings.chat.customCli.detectCmdLabel', 'Detect executable (optional)')}
          </Label>
          <Input
            id={`${baseId}-detect-cmd`}
            variant="code"
            value={form.detectCmd}
            onChange={(event) => setForm((prev) => ({ ...prev, detectCmd: event.target.value }))}
            placeholder={
              form.command || t('settings.chat.customCli.commandPlaceholder', 'openhands')
            }
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-expected-proc`}>
            {t('settings.chat.customCli.expectedProcessLabel', 'Process name (optional)')}
          </Label>
          <Input
            id={`${baseId}-expected-proc`}
            variant="code"
            value={form.expectedProcess}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, expectedProcess: event.target.value }))
            }
            placeholder={
              form.command || t('settings.chat.customCli.commandPlaceholder', 'openhands')
            }
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={`${baseId}-resume-args`}>
          {t('settings.chat.customCli.resumeArgsLabel', 'Resume arguments (optional)')}
        </Label>
        <Input
          id={`${baseId}-resume-args`}
          variant="code"
          value={form.resumeArgsText}
          onChange={(event) => setForm((prev) => ({ ...prev, resumeArgsText: event.target.value }))}
          placeholder={t('settings.chat.customCli.resumeArgsPlaceholder', 'resume {{sessionId}}')}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>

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
    </div>
  )
}
