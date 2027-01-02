import React, { useEffect, useId, useRef, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogFooter,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import type { PortForwardEntry } from '#shared/remote-runtime/ssh/ssh-types'
import { useTranslate } from '@/i18n/use-translate'
import { useDialogFocusReturn } from '@/components/dismiss/use-dialog-focus-return'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { Input } from '@/components/ui/input'
import {
  addPortForward,
  portForwardOwnerKey,
  updatePortForward,
  type PortForwardOwner
} from './port-forward-owner'
import {
  localPortAfterRemoteEdit,
  parsePort,
  portForwardFailure,
  valuesForNewPortForward,
  valuesOfPortForward,
  type PortForwardFormError,
  type PortForwardFormValues
} from './port-forward-form-values'

// The owner is pinned when the dialog opens so worktree navigation cannot redirect the forward.
export type PortForwardDialogState =
  | { mode: 'closed' }
  | {
      mode: 'add'
      owner: PortForwardOwner
      defaults: { remotePort?: number; remoteHost?: string; label?: string }
    }
  | { mode: 'edit'; owner: PortForwardOwner; entry: PortForwardEntry }

const NO_VALUES: PortForwardFormValues = {
  remotePort: '',
  localPort: '',
  remoteHost: 'localhost',
  label: ''
}

function initialValues(state: PortForwardDialogState): PortForwardFormValues {
  switch (state.mode) {
    case 'edit':
      return valuesOfPortForward(state.entry)
    case 'add':
      return valuesForNewPortForward(state.defaults)
    case 'closed':
      return NO_VALUES
  }
}

export function SshPortForwardDialog({
  state,
  onClose
}: {
  state: PortForwardDialogState
  onClose: () => void
}): React.JSX.Element {
  const isOpen = state.mode !== 'closed'
  // No DialogTrigger: Radix only refocuses that, so closing would drop the keyboard on the page.
  const returnFocus = useDialogFocusReturn(isOpen)
  const [unsaved, setUnsaved] = useState(false)

  const initial = initialValues(state)

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent
        size="form"
        scrollable
        className="grid-rows-[auto_minmax(4rem,1fr)_auto]"
        onInteractOutside={preventOutsideDismissWhenDirty(() => unsaved)}
        onCloseAutoFocus={returnFocus}
      >
        {state.mode !== 'closed' && (
          <PortForwardForm
            key={
              state.mode === 'edit'
                ? `edit-${state.entry.id}`
                : `add-${portForwardOwnerKey(state.owner)}-${initial.remotePort}-${initial.remoteHost}`
            }
            mode={state.mode}
            editId={state.mode === 'edit' ? state.entry.id : undefined}
            initial={initial}
            owner={state.owner}
            onClose={onClose}
            onUnsavedChange={setUnsaved}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function PortForwardForm({
  mode,
  editId,
  initial,
  owner,
  onClose,
  onUnsavedChange
}: {
  mode: 'add' | 'edit'
  editId?: string
  initial: PortForwardFormValues
  owner: PortForwardOwner
  onClose: () => void
  onUnsavedChange: (unsaved: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [remotePort, setRemotePort] = useState(initial.remotePort)
  const [localPort, setLocalPort] = useState(initial.localPort)
  const [remoteHost, setRemoteHost] = useState(initial.remoteHost)
  const [label, setLabel] = useState(initial.label)
  const unsaved =
    remotePort !== initial.remotePort ||
    localPort !== initial.localPort ||
    remoteHost !== initial.remoteHost ||
    label !== initial.label
  useEffect(() => {
    onUnsavedChange(unsaved)
    return () => onUnsavedChange(false)
  }, [unsaved, onUnsavedChange])
  const remoteInput = useRef<HTMLInputElement>(null)
  const localInput = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const [error, setError] = useState<PortForwardFormError | null>(null)
  const [submitting, setSubmitting] = useState(false)

  function portError(field: 'remote' | 'local', message: string): void {
    setError({ field, message })
    const input = field === 'remote' ? remoteInput.current : localInput.current
    input?.focus()
    input?.select()
  }

  async function handleSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (submitting) {
      return
    }
    setError(null)

    const rPort = parsePort(remotePort)
    const lPort = parsePort(localPort.trim() || remotePort)

    if (rPort === null) {
      portError(
        'remote',
        t(
          'auto.components.right.sidebar.PortsPanel.remotePortOutOfRange',
          'Remote port must be 1\u201365535'
        )
      )
      return
    }
    if (lPort === null) {
      portError(
        'local',
        t(
          'auto.components.right.sidebar.PortsPanel.localPortOutOfRange',
          'Local port must be 1\u201365535'
        )
      )
      return
    }

    const submittedForm = e.currentTarget
    setSubmitting(true)
    try {
      const change = {
        localPort: lPort,
        remoteHost: remoteHost.trim() || 'localhost',
        remotePort: rPort,
        label: label || undefined
      }
      await (mode === 'edit' && editId
        ? updatePortForward(owner, editId, change)
        : addPortForward(owner, change))
      // A dismissed request can finish after a different forward opens.
      if (submittedForm.isConnected) {
        onClose()
      }
    } catch (err) {
      const failure = portForwardFailure(err, lPort, t)
      if (failure.field === 'form') {
        setError(failure)
      } else {
        portError(failure.field, failure.message)
      }
    }
    setSubmitting(false)
  }

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      className="contents text-xs"
      onChange={() => setError(null)}
    >
      <DialogHeader>
        <DialogTitle>
          {mode === 'edit'
            ? t('auto.components.right.sidebar.PortsPanel.80206251c8', 'Edit Port Forward')
            : t('auto.components.right.sidebar.PortsPanel.907eb53ed2', 'Forward a Port')}
        </DialogTitle>
        <DialogDescription>
          <span className="block h-[2lh] overflow-y-auto scrollbar-sleek wrap-anywhere">
            {error ? (
              <span role="alert" id={errorId} className="text-destructive">
                {error.message}
              </span>
            ) : (
              <>
                {mode === 'edit'
                  ? t(
                      'auto.components.right.sidebar.PortsPanel.10360598a4',
                      'Update the port forwarding configuration.'
                    )
                  : t(
                      'auto.components.right.sidebar.PortsPanel.31e80cff2d',
                      'Forward a remote port to your local machine.'
                    )}
              </>
            )}
          </span>
        </DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 gap-2.5 overflow-y-auto scrollbar-sleek px-1 py-1 -mx-1 -my-1">
        <div className="grid grid-cols-2 gap-3">
          <label className="flex min-w-0 flex-col justify-end gap-1">
            <span className="font-medium">
              {t('auto.components.right.sidebar.PortsPanel.9e5a4118b0', 'Remote Port')}
            </span>
            <Input
              ref={remoteInput}
              density="compact"
              variant="code"
              readOnly={submitting}
              aria-invalid={error?.field === 'remote'}
              aria-describedby={error?.field === 'remote' ? errorId : undefined}
              type="text"
              inputMode="numeric"
              value={remotePort}
              onChange={(e) => {
                const value = e.target.value
                setRemotePort(value)
                const followed = localPortAfterRemoteEdit({ remotePort, localPort }, value)
                if (followed !== null) {
                  setLocalPort(followed)
                }
              }}
              placeholder="3000"
              autoFocus
              required
            />
          </label>

          <label className="flex min-w-0 flex-col justify-end gap-1">
            <span className="font-medium">
              {t('auto.components.right.sidebar.PortsPanel.b950b1948b', 'Local Port')}
            </span>
            <Input
              ref={localInput}
              density="compact"
              variant="code"
              readOnly={submitting}
              aria-invalid={error?.field === 'local'}
              aria-describedby={error?.field === 'local' ? errorId : undefined}
              type="text"
              inputMode="numeric"
              value={localPort}
              onChange={(e) => setLocalPort(e.target.value)}
              placeholder={t(
                'auto.components.right.sidebar.PortsPanel.d57545ff92',
                'Same as remote'
              )}
            />
          </label>
        </div>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="font-medium">
            {t('auto.components.right.sidebar.PortsPanel.a3721a50b0', 'Remote Host')}
          </span>
          <Input
            density="compact"
            variant="code"
            readOnly={submitting}
            type="text"
            value={remoteHost}
            onChange={(e) => setRemoteHost(e.target.value)}
            placeholder={t('auto.components.right.sidebar.PortsPanel.17bea6e391', 'localhost')}
          />
        </label>

        <label className="flex min-w-0 flex-col justify-end gap-1">
          <span className="font-medium">
            {t('auto.components.right.sidebar.PortsPanel.8dfed0a15c', 'Label (optional)')}
          </span>
          <Input
            density="compact"
            readOnly={submitting}
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t('auto.components.right.sidebar.PortsPanel.4eb801ce93', 'dev-server')}
          />
        </label>
      </div>
      <DialogFooter className="mt-0">
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          {t('auto.components.right.sidebar.PortsPanel.3ea4a02a8f', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={submitting || !remotePort}>
          {submitting
            ? mode === 'edit'
              ? t('auto.components.right.sidebar.PortsPanel.d7c83cfd24', 'Saving...')
              : t('auto.components.right.sidebar.PortsPanel.9f475dc994', 'Forwarding...')
            : mode === 'edit'
              ? t('auto.components.right.sidebar.PortsPanel.9079776663', 'Save')
              : t('auto.components.right.sidebar.PortsPanel.c9d106547a', 'Forward')}
        </Button>
      </DialogFooter>
    </form>
  )
}
