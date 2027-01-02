import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import React, { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { sshCredentialPromptCopy } from './ssh-credential-prompt-copy'

export function SshPassphraseDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const request = useAppStoreKey(
    'sshCredentialQueue',
    (sshCredentialQueue) => sshCredentialQueue[0] ?? null
  )
  const targetLabels = useAppStoreKey('sshTargetLabels')
  const removeRequest = appStoreActions.removeSshCredentialRequest
  const [value, setValue] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const focusFrameRef = useRef<number | null>(null)

  const open = request !== null

  const requestId = request?.requestId
  const [attempted, setAttempted] = useSubmitAttempt(open)

  // Reset before paint so new requests cannot flash the previous credential.
  const [prevRequestId, setPrevRequestId] = useState(requestId)
  if (requestId !== prevRequestId) {
    setPrevRequestId(requestId)
    setAttempted(false)
    if (requestId) {
      setValue('')
      setSubmitting(false)
    }
  }

  // Ref-owned focus frames avoid passive request effects and cancel on request/input replacement.
  const setInputRef = useCallback(
    (input: HTMLInputElement | null): void => {
      inputRef.current = input
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current)
        focusFrameRef.current = null
      }
      if (!input || !requestId) {
        return
      }
      focusFrameRef.current = requestAnimationFrame(() => {
        focusFrameRef.current = null
        if (inputRef.current === input) {
          input.focus()
        }
      })
    },
    [requestId]
  )

  const handleSubmit = useCallback(async () => {
    // Keyboard-interactive prompts may accept empty Enter for MFA; passwords/passphrases cannot.
    setAttempted(true)
    if (submitting || !request || (!value && request.kind !== 'keyboard-interactive')) {
      return
    }
    setSubmitting(true)
    try {
      await window.api.ssh.submitCredential({ requestId: request.requestId, value })
      removeRequest(request.requestId)
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : translate(
              'auto.components.settings.SshPassphraseDialog.b8e88fd0de',
              'Failed to submit SSH credential'
            )
      )
      setSubmitting(false)
    }
  }, [request, value, removeRequest, submitting, setAttempted])

  const handleCancel = useCallback(async () => {
    if (request) {
      setSubmitting(true)
      try {
        await window.api.ssh.submitCredential({ requestId: request.requestId, value: null })
        removeRequest(request.requestId)
      } catch (err) {
        toast.error(
          err instanceof Error
            ? err.message
            : translate(
                'auto.components.settings.SshPassphraseDialog.c55f105262',
                'Failed to cancel SSH credential request'
              )
        )
        setSubmitting(false)
      }
    }
  }, [request, removeRequest])

  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => value !== '' || submitting)

  const credentialError = useFieldError(
    attempted && !value && request?.kind !== 'keyboard-interactive'
  )
  if (!request) {
    return null
  }

  const label = targetLabels.get(request.targetId) ?? request.targetId
  const isPassword = request.kind === 'password'
  const isKeyboardInteractive = request.kind === 'keyboard-interactive'
  const copy = sshCredentialPromptCopy(request, t)

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && void handleCancel()}>
      {/* Credential prompts must cover existing menus/popovers, whose z-order exceeds the default dialog. */}
      <DialogContent
        showCloseButton={false}
        overlayClassName="!z-[140]"
        className="!z-[150] max-w-[360px]"
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
        <DialogHeader>
          <DialogTitle className="text-sm">
            {isKeyboardInteractive
              ? t('auto.components.settings.SshPassphraseDialog.a21f9e74c0', 'SSH Verification')
              : isPassword
                ? t('auto.components.settings.SshPassphraseDialog.106bd57f4a', 'SSH Password')
                : t(
                    'auto.components.settings.SshPassphraseDialog.1f3dde805d',
                    'SSH Key Passphrase'
                  )}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {copy.intro} <span className="font-medium">{label}</span>
          </DialogDescription>
        </DialogHeader>
        <div>
          <label
            htmlFor="ssh-credential-input"
            className="text-[11px] font-medium text-muted-foreground mb-1 block whitespace-pre-wrap break-words"
          >
            {copy.fieldLabel}
          </label>
          <Input
            id="ssh-credential-input"
            ref={setInputRef}
            type={isKeyboardInteractive && request.echo ? 'text' : 'password'}
            {...credentialError.props}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void handleSubmit()
              }
            }}
            placeholder={copy.placeholder}
            className="h-8 text-sm"
            disabled={submitting}
          />
          {credentialError.hint}
        </div>
        <DialogFooter className="mt-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleCancel()}
            disabled={submitting}
          >
            {t('auto.components.settings.SshPassphraseDialog.d5a234456f', 'Cancel')}
          </Button>
          <Button size="sm" onClick={() => void handleSubmit()} disabled={submitting}>
            {copy.submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
