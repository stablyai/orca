import { createContext, useContext, useEffect, useId, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import {
  customAcpAgentIdFromName,
  parseCustomAcpEnvText,
  type CustomAcpAgentConfig
} from '#shared/acp/custom-acp-agents'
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
import { Textarea } from '../../ui/textarea'
import { useMcpHostPlatform } from '../mcp-servers/mcp-server-agents'
import {
  hasCustomAcpAdvancedFields,
  initialCustomAcpAgentFormState,
  parseCustomAcpAgentForm,
  type CustomAcpAgentFormState
} from './custom-acp-agent-form'

import { CustomAcpAdvancedFields } from './CustomAcpAdvancedFields'
import { CustomAcpProbeSection } from './CustomAcpProbeSection'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'

export const CustomAgentDirtyContext = createContext<((dirty: boolean) => void) | undefined>(
  undefined
)

type CustomAcpAgentDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  initial?: CustomAcpAgentConfig | null
  existingIds: readonly string[]
  target?: RuntimeClientTarget
  onSave: (agent: CustomAcpAgentConfig) => Promise<void> | void
}

export type CustomAcpAgentFormProps = {
  initial?: CustomAcpAgentConfig | null
  existingIds: readonly string[]
  target?: RuntimeClientTarget
  onSave: (agent: CustomAcpAgentConfig) => Promise<void> | void
  onClose: () => void
  onCancel?: () => void
  embedded?: boolean
}

function appendMissingEnvVars(envText: string, names: readonly string[]): string {
  const existing = parseCustomAcpEnvText(envText).env
  const additions = names.filter((name) => !(name in existing)).map((name) => `${name}=`)
  if (additions.length === 0) {
    return envText
  }
  return envText.trim() ? `${envText.trimEnd()}\n${additions.join('\n')}` : additions.join('\n')
}

function CustomAgentFormFooter({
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

function CustomAcpCoreFields({
  baseId,
  isEditing,
  derivedId,
  form,
  setForm
}: {
  baseId: string
  isEditing: boolean
  derivedId: string
  form: CustomAcpAgentFormState
  setForm: React.Dispatch<React.SetStateAction<CustomAcpAgentFormState>>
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
              placeholder={t('settings.chat.customAcp.namePlaceholder', 'Mistral Vibe')}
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
              placeholder={t('settings.chat.customAcp.idPlaceholder', 'mistral-vibe-acp')}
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
              placeholder={t('settings.chat.customAcp.commandPlaceholder', 'vibe-acp')}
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
              placeholder={t('settings.chat.customAcp.argsPlaceholder', 'acp')}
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
              'settings.chat.customAcp.envPlaceholder',
              'MISTRAL_API_KEY=...\nLOG_LEVEL=info'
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

export function CustomAcpAgentForm({
  initial,
  existingIds,
  target,
  onSave,
  onClose,
  onCancel,
  embedded = false
}: CustomAcpAgentFormProps): React.JSX.Element {
  const t = useTranslate()
  const platform = useMcpHostPlatform(target ?? { kind: 'local' })
  const baseId = useId()
  const isEditing = Boolean(initial)
  const [form, setForm] = useState<CustomAcpAgentFormState>(() =>
    initialCustomAcpAgentFormState(initial)
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(() => hasCustomAcpAdvancedFields(initial))
  const mountedRef = useRef(true)
  const [initialForm] = useState(() => initialCustomAcpAgentFormState(initial))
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

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving) {
      return
    }
    const result = parseCustomAcpAgentForm(form, derivedId, otherIds, t, platform, initial)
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
              : t('settings.chat.customAcp.errorSaveFailed', 'Failed to save custom ACP agent.')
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
                ? t('settings.chat.customAcp.editTitle', 'Edit custom ACP agent')
                : t('settings.chat.customAcp.addTitle', 'Add custom ACP agent')}
            </DialogTitle>
            <DialogDescription>
              {t(
                'settings.chat.customAcp.dialogDescription',
                'Connect any stdio Agent Client Protocol (ACP) server to Orca Chat UI.'
              )}
            </DialogDescription>
          </DialogHeader>
        </div>
      ) : null}

      <div className="space-y-5">
        <CustomAcpCoreFields
          baseId={baseId}
          isEditing={isEditing}
          derivedId={derivedId}
          form={form}
          setForm={setForm}
        />

        {target ? (
          <CustomAcpProbeSection
            target={target}
            command={form.command}
            argsText={form.argsText}
            envText={form.envText}
            disabled={saving}
            onApplyLoginCommand={(loginCmd) => {
              setForm((prev) => ({ ...prev, loginCommandText: loginCmd }))
              setAdvancedOpen(true)
            }}
            onAppendEnvVars={(names) =>
              setForm((prev) => ({
                ...prev,
                envText: appendMissingEnvVars(prev.envText, names)
              }))
            }
          />
        ) : null}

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
              {t('settings.chat.customAcp.advancedOptional', 'Icon, permissions, sign-in')}
            </span>
          </button>
          <Collapse open={advancedOpen} keepMounted id={`${baseId}-advanced`}>
            <div className="border-t border-border/70 px-3.5 pt-1 pb-3.5">
              <CustomAcpAdvancedFields baseId={baseId} form={form} setForm={setForm} />
            </div>
          </Collapse>
        </div>
      </div>

      {error ? <DialogError>{error}</DialogError> : null}

      <CustomAgentFormFooter saving={saving} isEditing={isEditing} onCancel={onCancel} />
    </form>
  )
}

export function CustomAcpAgentDialog({
  open,
  onOpenChange,
  initial,
  existingIds,
  target,
  onSave
}: CustomAcpAgentDialogProps): React.JSX.Element {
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
            <CustomAcpAgentForm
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
