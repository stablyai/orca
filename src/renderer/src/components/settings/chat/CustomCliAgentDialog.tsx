import { useId, useState } from 'react'
import { customAcpAgentIdFromName } from '#shared/acp/custom-acp-agents'
import type { CustomCliAgentConfig } from '#shared/agent-launch/custom-cli-agents'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { DialogCancel, DialogDisclosure, DialogError } from '../../ui/dialog-parts'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Textarea } from '../../ui/textarea'
import { CustomCliAdvancedFields } from './CustomCliAdvancedFields'
import {
  getBuiltInCliProfilePresets,
  hasCustomCliAdvancedFields,
  initialCustomCliAgentFormState,
  parseCustomCliAgentForm,
  type CustomCliAgentFormState
} from './custom-cli-agent-form'

export type CustomCliAgentFormProps = {
  initial?: CustomCliAgentConfig | null
  existingIds: readonly string[]
  onSave: (agent: CustomCliAgentConfig) => Promise<void> | void
  onClose: () => void
  onCancel?: () => void
  embedded?: boolean
}

function CustomCliPresetSelect({
  presets,
  onSelect
}: {
  presets: readonly { key: string; label: string }[]
  onSelect: (key: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-1.5">
      <Label>{t('settings.chat.customCli.presetLabel', 'Start from preset (optional)')}</Label>
      <Select onValueChange={onSelect}>
        <SelectTrigger>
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

function CustomCliFormFooter({
  saving,
  isEditing,
  onCancel
}: {
  saving: boolean
  isEditing: boolean
  onCancel?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DialogFooter>
      {onCancel ? (
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
          {t('auto.components.ui.dialog-parts.cancel', 'Cancel')}
        </Button>
      ) : (
        <DialogCancel disabled={saving} />
      )}
      <Button type="submit" size="sm" disabled={saving}>
        {isEditing
          ? t('settings.chat.customAcp.saveChanges', 'Save changes')
          : t('settings.chat.customAcp.addButton', 'Add agent')}
      </Button>
    </DialogFooter>
  )
}

export function CustomCliAgentForm({
  initial,
  existingIds,
  onSave,
  onClose,
  onCancel,
  embedded = false
}: CustomCliAgentFormProps): React.JSX.Element {
  const t = useTranslate()
  const baseId = useId()
  const isEditing = Boolean(initial)
  const [form, setForm] = useState<CustomCliAgentFormState>(() =>
    initialCustomCliAgentFormState(initial)
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(() => hasCustomCliAdvancedFields(initial))

  const otherIds = isEditing ? existingIds.filter((id) => id !== initial?.id) : existingIds
  const derivedId =
    isEditing || form.idTouched
      ? form.id.trim()
      : form.name.trim()
        ? customAcpAgentIdFromName(form.name, otherIds)
        : ''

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

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving) {
      return
    }
    const result = parseCustomCliAgentForm(form, derivedId, otherIds, t, initial)
    if (!result.ok) {
      setError(result.error)
      return
    }
    setError(null)
    setSaving(true)
    await Promise.resolve(onSave(result.data))
      .then(() => {
        onClose()
      })
      .catch((saveError: unknown) => {
        setError(
          saveError instanceof Error
            ? saveError.message
            : t('settings.chat.customCli.errorSaveFailed', 'Failed to save custom CLI agent.')
        )
      })
      .finally(() => {
        setSaving(false)
      })
  }

  return (
    <form onSubmit={handleSubmit} className={embedded ? 'space-y-4 px-6 pt-1 pb-6' : 'space-y-4'}>
      <DialogHeader>
        <DialogTitle>
          {isEditing
            ? t('settings.chat.customCli.editTitle', 'Edit custom CLI agent')
            : t('settings.chat.customCli.addTitle', 'Add custom CLI agent')}
        </DialogTitle>
        <DialogDescription>
          {t(
            'settings.chat.customCli.dialogDescription',
            'Launch any terminal agent CLI or alternate profile from Orca’s new-tab menu with optional status hooks.'
          )}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-3">
        {!isEditing ? <CustomCliPresetSelect presets={presets} onSelect={applyPreset} /> : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-name`}>
              {t('settings.chat.customAcp.nameLabel', 'Name')}
            </Label>
            <Input
              id={`${baseId}-name`}
              value={form.name}
              onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
              placeholder={t('settings.chat.customCli.namePlaceholder', 'OpenHands CLI')}
              autoFocus
              autoComplete="off"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-id`}>{t('settings.chat.customAcp.idLabel', 'ID')}</Label>
            <Input
              id={`${baseId}-id`}
              variant="code"
              value={derivedId}
              disabled={isEditing}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, id: event.target.value, idTouched: true }))
              }
              placeholder={t('settings.chat.customCli.idPlaceholder', 'openhands')}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={`${baseId}-command`}>
              {t('settings.chat.customAcp.commandLabel', 'Command')}
            </Label>
            <Input
              id={`${baseId}-command`}
              variant="code"
              value={form.command}
              onChange={(event) => setForm((prev) => ({ ...prev, command: event.target.value }))}
              placeholder={t('settings.chat.customCli.commandPlaceholder', 'openhands')}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="space-y-1.5 sm:col-span-3">
            <Label htmlFor={`${baseId}-args`}>
              {t('settings.chat.customAcp.argsLabel', 'Arguments')}
            </Label>
            <Input
              id={`${baseId}-args`}
              variant="code"
              value={form.argsText}
              onChange={(event) => setForm((prev) => ({ ...prev, argsText: event.target.value }))}
              placeholder={t('settings.chat.customCli.argsPlaceholder', '--profile work')}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-env`}>
            {t('settings.chat.customAcp.envLabel', 'Environment variables (optional)')}
          </Label>
          <Textarea
            id={`${baseId}-env`}
            variant="code"
            value={form.envText}
            onChange={(event) => setForm((prev) => ({ ...prev, envText: event.target.value }))}
            placeholder={t(
              'settings.chat.customCli.envPlaceholder',
              'CLAUDE_CONFIG_DIR=~/.claude-work'
            )}
            rows={2}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        <DialogDisclosure
          label={t('settings.chat.customAcp.advancedLabel', 'Advanced options')}
          variant="plain"
          open={advancedOpen}
          onOpenChange={setAdvancedOpen}
        >
          <CustomCliAdvancedFields
            baseId={baseId}
            derivedId={derivedId}
            form={form}
            setForm={setForm}
          />
        </DialogDisclosure>
      </div>

      {error ? <DialogError>{error}</DialogError> : null}

      <CustomCliFormFooter saving={saving} isEditing={isEditing} onCancel={onCancel} />
    </form>
  )
}

export function CustomCliAgentDialog({
  open,
  onOpenChange,
  initial,
  existingIds,
  onSave
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initial?: CustomCliAgentConfig | null
  existingIds: readonly string[]
  onSave: (agent: CustomCliAgentConfig) => Promise<void> | void
}): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent surface="security" scrollable className="sm:max-w-lg">
          <CustomCliAgentForm
            key={initial?.id ?? 'new'}
            initial={initial}
            existingIds={existingIds}
            onSave={onSave}
            onClose={() => onOpenChange(false)}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
