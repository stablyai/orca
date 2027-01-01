import { useId, useState } from 'react'
import { parseCustomAcpEnvText, type CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { Dialog, DialogContent } from '../../ui/dialog'
import { DialogError } from '../../ui/dialog-parts'
import { useMcpHostPlatform } from '../mcp-servers/mcp-server-agents'
import {
  hasCustomAcpAdvancedFields,
  initialCustomAcpAgentFormState,
  parseCustomAcpAgentForm
} from './custom-acp-agent-form'

import { CustomAcpAdvancedFields } from './CustomAcpAdvancedFields'
import { CustomAcpProbeSection } from './CustomAcpProbeSection'
import {
  CustomAgentAdvancedSection,
  CustomAgentCoreFields,
  CustomAgentDirtyContext,
  CustomAgentFormFooter,
  CustomAgentFormHeader
} from './CustomAgentFormParts'
import { useCustomAgentForm } from './use-custom-agent-form'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'

type CustomAcpAgentDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  initial?: CustomAcpAgentConfig | null
  existingIds: readonly string[]
  target?: RuntimeClientTarget
  onSave: (agent: CustomAcpAgentConfig) => Promise<void> | void
}

type CustomAcpAgentFormProps = {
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
  const { isEditing, form, setForm, derivedId, saving, error, handleSubmit } = useCustomAgentForm({
    initial,
    initialState: initialCustomAcpAgentFormState,
    existingIds,
    parse: (draft, id, otherIds) =>
      parseCustomAcpAgentForm(draft, id, otherIds, t, platform, initial),
    onSave,
    onClose,
    saveFailedText: () =>
      t('settings.chat.customAcp.errorSaveFailed', 'Failed to save custom ACP agent.')
  })
  const [advancedOpen, setAdvancedOpen] = useState(() => hasCustomAcpAdvancedFields(initial))
  return (
    <form onSubmit={handleSubmit} className={embedded ? 'space-y-5 px-6 pt-4 pb-6' : 'space-y-5'}>
      {!embedded ? (
        <CustomAgentFormHeader
          title={
            isEditing
              ? t('settings.chat.customAcp.editTitle', 'Edit custom ACP agent')
              : t('settings.chat.customAcp.addTitle', 'Add custom ACP agent')
          }
          description={t(
            'settings.chat.customAcp.dialogDescription',
            'Connect any stdio Agent Client Protocol (ACP) server to Orca Chat UI.'
          )}
        />
      ) : null}

      <div className="space-y-5">
        <CustomAgentCoreFields
          baseId={baseId}
          isEditing={isEditing}
          derivedId={derivedId}
          form={form}
          setForm={setForm}
          placeholders={{
            name: t('settings.chat.customAcp.namePlaceholder', 'Mistral Vibe'),
            id: t('settings.chat.customAcp.idPlaceholder', 'mistral-vibe-acp'),
            command: t('settings.chat.customAcp.commandPlaceholder', 'vibe-acp'),
            args: t('settings.chat.customAcp.argsPlaceholder', 'acp'),
            env: t('settings.chat.customAcp.envPlaceholder', 'MISTRAL_API_KEY=...\nLOG_LEVEL=info')
          }}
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

        <CustomAgentAdvancedSection
          id={`${baseId}-advanced`}
          open={advancedOpen}
          onToggle={() => setAdvancedOpen((open) => !open)}
          hint={t('settings.chat.customAcp.advancedOptional', 'Icon, permissions, sign-in')}
        >
          <CustomAcpAdvancedFields baseId={baseId} form={form} setForm={setForm} />
        </CustomAgentAdvancedSection>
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
