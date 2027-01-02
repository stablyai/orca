import { useId, useState } from 'react'
import type { CustomCliAgentConfig } from '#shared/agent-launch/custom-cli-agents'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { Dialog, DialogContent } from '../../ui/dialog'
import { DialogError } from '../../ui/dialog-parts'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { useMcpHostPlatform } from '../mcp-servers/mcp-server-agents'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import {
  CustomAgentAdvancedSection,
  CustomAgentCoreFields,
  CustomAgentDirtyContext,
  CustomAgentFormFooter,
  CustomAgentFormHeader
} from './CustomAgentFormParts'
import { useCustomAgentForm } from './use-custom-agent-form'
import { CustomCliAdvancedFields } from './CustomCliAdvancedFields'
import {
  getBuiltInCliProfilePresets,
  hasCustomCliAdvancedFields,
  initialCustomCliAgentFormState,
  parseCustomCliAgentForm
} from './custom-cli-agent-form'

type CustomCliAgentFormProps = {
  initial?: CustomCliAgentConfig | null
  existingIds: readonly string[]
  target: RuntimeClientTarget
  onSave: (agent: CustomCliAgentConfig) => Promise<void> | void
  onClose: () => void
  onCancel?: () => void
  embedded?: boolean
}

function CustomCliPresetSelect({
  id,
  presets,
  onSelect
}: {
  id: string
  presets: readonly { key: string; label: string }[]
  onSelect: (key: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        {t('settings.chat.customCli.presetLabel', 'Start from preset (optional)')}
      </Label>
      <Select onValueChange={onSelect}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue
            placeholder={t(
              'settings.chat.customCli.presetPlaceholder',
              'Blank CLI or clone a built-in profile…'
            )}
          />
        </SelectTrigger>
        <SelectContent>
          {presets.map((preset) => (
            <SelectItem key={preset.key} value={preset.key}>
              {preset.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function CustomCliAgentForm({
  initial,
  existingIds,
  target,
  onSave,
  onClose,
  onCancel,
  embedded = false
}: CustomCliAgentFormProps): React.JSX.Element {
  const t = useTranslate()
  const platform = useMcpHostPlatform(target)
  const baseId = useId()
  const { isEditing, form, setForm, derivedId, saving, error, handleSubmit } = useCustomAgentForm({
    initial,
    initialState: initialCustomCliAgentFormState,
    existingIds,
    parse: (draft, id, otherIds) =>
      parseCustomCliAgentForm(draft, id, otherIds, t, platform, initial),
    onSave,
    onClose,
    saveFailedText: () =>
      t('settings.chat.customCli.errorSaveFailed', 'Failed to save custom CLI agent.')
  })
  const [advancedOpen, setAdvancedOpen] = useState(() => hasCustomCliAdvancedFields(initial))
  const presets = getBuiltInCliProfilePresets(t)

  const applyPreset = (key: string): void => {
    const preset = presets.find((item) => item.key === key)
    if (!preset) {
      return
    }
    setForm((prev) => ({
      ...prev,
      name: preset.name,
      id: '',
      idTouched: false,
      command: preset.command,
      argsText: preset.argsText,
      envText: preset.envText,
      promptInjectionMode: preset.promptInjectionMode,
      promptFlag: preset.promptFlag || '-p',
      hookPreset: preset.hookPreset
    }))
    if (preset.hookPreset !== 'none' || preset.promptInjectionMode !== 'stdin-after-start') {
      setAdvancedOpen(true)
    }
  }

  return (
    <form onSubmit={handleSubmit} className={embedded ? 'space-y-5 px-6 pt-4 pb-6' : 'space-y-5'}>
      {!embedded ? (
        <CustomAgentFormHeader
          title={
            isEditing
              ? t('settings.chat.customCli.editTitle', 'Edit custom CLI agent')
              : t('settings.chat.customCli.addTitle', 'Add custom CLI agent')
          }
          description={t(
            'settings.chat.customCli.dialogDescription',
            'Launch any terminal agent CLI or alternate profile from Orca’s new-tab menu with optional status hooks.'
          )}
        />
      ) : null}

      <div className="space-y-5">
        {!isEditing ? (
          <CustomCliPresetSelect id={`${baseId}-preset`} presets={presets} onSelect={applyPreset} />
        ) : null}

        <CustomAgentCoreFields
          baseId={baseId}
          isEditing={isEditing}
          derivedId={derivedId}
          form={form}
          setForm={setForm}
          placeholders={{
            name: t('settings.chat.customCli.namePlaceholder', 'OpenHands CLI'),
            id: t('settings.chat.customCli.idPlaceholder', 'openhands'),
            command: t('settings.chat.customCli.commandPlaceholder', 'openhands'),
            args: t('settings.chat.customCli.argsPlaceholder', '--profile work'),
            env: t('settings.chat.customCli.envPlaceholder', 'CLAUDE_CONFIG_DIR=~/.claude-work')
          }}
        />

        <CustomAgentAdvancedSection
          id={`${baseId}-advanced`}
          open={advancedOpen}
          onToggle={() => setAdvancedOpen((open) => !open)}
          hint={t('settings.chat.customCli.advancedOptional', 'Hooks, prompts, detection, icon')}
        >
          <CustomCliAdvancedFields
            baseId={baseId}
            derivedId={derivedId}
            form={form}
            setForm={setForm}
          />
        </CustomAgentAdvancedSection>
      </div>

      {error ? <DialogError>{error}</DialogError> : null}

      <CustomAgentFormFooter saving={saving} isEditing={isEditing} onCancel={onCancel} />
    </form>
  )
}

export function CustomCliAgentDialog({
  open,
  onOpenChange,
  initial,
  existingIds,
  target,
  onSave
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initial?: CustomCliAgentConfig | null
  existingIds: readonly string[]
  target: RuntimeClientTarget
  onSave: (agent: CustomCliAgentConfig) => Promise<void> | void
}): React.JSX.Element {
  const [dirty, setDirty] = useState(false)
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => dirty)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent
          surface="security"
          scrollable
          className="sm:max-w-lg"
          onPointerDownOutside={guardOutsideDismiss}
          onInteractOutside={guardOutsideDismiss}
        >
          <CustomAgentDirtyContext.Provider value={setDirty}>
            <CustomCliAgentForm
              key={initial?.id ?? 'new'}
              initial={initial}
              existingIds={existingIds}
              target={target}
              onSave={onSave}
              onClose={() => onOpenChange(false)}
            />
          </CustomAgentDirtyContext.Provider>
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
