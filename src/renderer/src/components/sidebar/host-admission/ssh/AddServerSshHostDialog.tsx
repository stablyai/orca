import { useState } from 'react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import {
  EMPTY_FORM,
  isSshTargetFormDirty,
  type EditingTarget
} from '../../../ssh-host-form/ssh-target-draft'
import {
  addRuntimeSshTarget,
  listRuntimeEditableSshTargets
} from '@/runtime/hosts/ssh/runtime-ssh-target-management'
import { refreshRuntimeEnvironmentSshTargetMetadata } from '@/runtime/hosts/ssh/runtime-environment-ssh-state'
import { AddRemoteHostSshFormPanel } from './AddRemoteHostSshFormPanel'
import { type SshFieldError, saveNewSshHostFromForm } from './add-remote-host-ssh-actions'
import { migrateViewerGroupingOverridesForReadoptions } from './viewer-grouping-override-readoption'
import { runWithFinally } from '@/lib/run-with-finally'
import { appStoreActions } from '@/store/actions'

// Shared from the start: this client can only open a server's SSH host once it is shared.
const NEW_SERVER_HOST_FORM: EditingTarget = { ...EMPTY_FORM, relayToPairedClients: true }

/** Adds an SSH host to a paired server's own list; nothing is saved on this client. */
export function AddServerSshHostDialog({
  environmentId,
  serverLabel,
  open,
  onOpenChange,
  onSaved
}: {
  environmentId: string
  serverLabel: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}): React.JSX.Element {
  const [form, setForm] = useState<EditingTarget>(NEW_SERVER_HOST_FORM)
  const [isSaving, setIsSaving] = useState(false)
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  const close = (): void => {
    if (isSaving) {
      return
    }
    setForm(NEW_SERVER_HOST_FORM)
    onOpenChange(false)
  }

  const save = async (report: (error: SshFieldError) => void): Promise<void> => {
    setIsSaving(true)
    await runWithFinally(
      async () => {
        const outcome = await saveNewSshHostFromForm({
          form,
          ssh: {
            listTargets: () => listRuntimeEditableSshTargets(environmentId),
            addTarget: ({ target }) => addRuntimeSshTarget(environmentId, target)
          },
          // The owning server announces re-adopted repositories itself; only this viewer's overrides follow here.
          recordSshRepoReadoptions: migrateViewerGroupingOverridesForReadoptions,
          setSshTargetsMetadata: () => {
            void refreshRuntimeEnvironmentSshTargetMetadata(environmentId).catch(() => {})
          },
          recordFeatureInteraction
        })
        if (typeof outcome === 'object') {
          report(outcome)
        } else if (outcome === 'saved') {
          setForm(NEW_SERVER_HOST_FORM)
          onOpenChange(false)
          onSaved()
        }
      },
      () => setIsSaving(false)
    )
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent
        onInteractOutside={preventOutsideDismissWhenDirty(() =>
          isSshTargetFormDirty(form, NEW_SERVER_HOST_FORM)
        )}
        density="responsive"
        className="@container/ssh flex h-[min(30rem,calc(100dvh-3rem))] flex-col overflow-clip sm:max-w-xl"
      >
        <AddRemoteHostSshFormPanel
          form={form}
          disabled={isSaving}
          preferAdvancedOpen={false}
          configIdentityAlias={null}
          onFormChange={setForm}
          onSubmit={(report) => void save(report)}
          onCancel={close}
          serverLabel={serverLabel}
        />
      </DialogContent>
    </Dialog>
  )
}
