import { useContext, useEffect, useId, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { customAcpAgentIdFromName } from '#shared/acp/custom-acp-agents'
import type { CustomCliAgentConfig } from '#shared/agent-launch/custom-cli-agents'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../../ui/button'
import { Collapse } from '../../ui/collapse'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { DialogCancel, DialogError } from '../../ui/dialog-parts'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Textarea } from '../../ui/textarea'
import { useMcpHostPlatform } from '../mcp-servers/mcp-server-agents'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { CustomAgentDirtyContext } from './CustomAcpAgentDialog'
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
    <div className="border-t border-border/70 pt-4">
      <DialogFooter>
        {onCancel ? (
          <Button type="button" variant="outline" size="sm" disabled={saving} onClick={onCancel}>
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
    </div>
  )
}

function CustomCliCoreFields({
  baseId,
  isEditing,
  derivedId,
  form,
  setForm
}: {
  baseId: string
  isEditing: boolean
  derivedId: string
  form: CustomCliAgentFormState
  setForm: React.Dispatch<React.SetStateAction<CustomCliAgentFormState>>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <section className="space-y-3">
        <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          {t('settings.chat.customAcp.sectionIdentity', 'Identity')}
        </h3>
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
      </section>

      <section className="space-y-3">
        <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          {t('settings.chat.customAcp.sectionLaunch', 'Launch')}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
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
          <div className="space-y-1.5">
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
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.chat.customAcp.envHelp',
              'One KEY=value pair per line, passed to the agent process.'
            )}
          </p>
        </div>
      </section>
    </>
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
  const isEditing = Boolean(initial)
  const [form, setForm] = useState<CustomCliAgentFormState>(() =>
    initialCustomCliAgentFormState(initial)
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(() => hasCustomCliAdvancedFields(initial))
  const mountedRef = useRef(true)
  const [initialForm] = useState(() => initialCustomCliAgentFormState(initial))
  const onDirtyChange = useContext(CustomAgentDirtyContext)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      onDirtyChange?.(false)
    }
  }, [onDirtyChange])
  useEffect(() => {
    const current = { ...form, idTouched: false }
    const baseline = { ...initialForm, idTouched: false }
    onDirtyChange?.(JSON.stringify(current) !== JSON.stringify(baseline))
  }, [form, initialForm, onDirtyChange])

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
    const result = parseCustomCliAgentForm(form, derivedId, otherIds, t, platform, initial)
    if (!result.ok) {
      setError(result.error)
      return
    }
    setError(null)
    setSaving(true)
    await Promise.resolve(onSave(result.data))
      .then(() => {
        if (mountedRef.current) {
          onClose()
        }
      })
      .catch((saveError: unknown) => {
        if (mountedRef.current) {
          setError(
            saveError instanceof Error
              ? saveError.message
              : t('settings.chat.customCli.errorSaveFailed', 'Failed to save custom CLI agent.')
          )
        }
      })
      .finally(() => {
        if (mountedRef.current) {
          setSaving(false)
        }
      })
  }

  return (
    <form onSubmit={handleSubmit} className={embedded ? 'space-y-5 px-6 pt-4 pb-6' : 'space-y-5'}>
      {!embedded ? (
        <div className="border-b border-border/70 pb-4">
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
        </div>
      ) : null}

      <div className="space-y-5">
        {!isEditing ? (
          <CustomCliPresetSelect id={`${baseId}-preset`} presets={presets} onSelect={applyPreset} />
        ) : null}

        <CustomCliCoreFields
          baseId={baseId}
          isEditing={isEditing}
          derivedId={derivedId}
          form={form}
          setForm={setForm}
        />

        <div className="rounded-lg border border-border/70 bg-muted/15">
          <button
            type="button"
            aria-expanded={advancedOpen}
            aria-controls={`${baseId}-advanced`}
            onClick={() => setAdvancedOpen((open) => !open)}
            className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
          >
            <span className="flex items-center gap-1.5">
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
                  advancedOpen && 'rotate-90'
                )}
              />
              {t('settings.chat.customAcp.advancedLabel', 'Advanced options')}
            </span>
            <span className="text-[11px] font-normal text-muted-foreground/80">
              {t('settings.chat.customCli.advancedOptional', 'Hooks, prompts, detection, icon')}
            </span>
          </button>
          <Collapse open={advancedOpen} keepMounted id={`${baseId}-advanced`}>
            <div className="border-t border-border/70 px-3.5 pt-1 pb-3.5">
              <CustomCliAdvancedFields
                baseId={baseId}
                derivedId={derivedId}
                form={form}
                setForm={setForm}
              />
            </div>
          </Collapse>
        </div>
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
