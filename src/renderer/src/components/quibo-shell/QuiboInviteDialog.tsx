import type React from 'react'
import { useId, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useRequiredField } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  QUIBO_INVITE_HOURS,
  QUIBO_INVITE_ROLES,
  type QuiboInviteRole
} from '../../../../shared/quibo/invite-member'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { inviteQuiboMemberRpc } from './quibo-invite-client'
import { orgRoleLabel } from './quibo-org-access'

type Problem = Exclude<Awaited<ReturnType<typeof inviteQuiboMemberRpc>>, { ok: true }>

function problemText(problem: Problem, name: string, t: Translate): string {
  if ('needsUpdate' in problem) {
    return t(
      'quibo.shell.invite.needsUpdate',
      'The computer that runs this organisation cannot invite people yet. Update Quibo there.'
    )
  }
  const { error, memberId, unconfirmed } = problem
  if (memberId) {
    return unconfirmed
      ? t(
          'quibo.shell.invite.codeUnconfirmed',
          '{{name}} was added, but the engine did not send the sign-in code. Try again to replace it.',
          { name }
        )
      : t(
          'quibo.shell.invite.codeRefused',
          '{{name}} was added, but has no sign-in code: {{reason}}',
          { name, reason: error ?? '' }
        )
  }
  return unconfirmed
    ? t(
        'quibo.shell.invite.unconfirmed',
        'The engine did not confirm it, but it may have added {{name}}. Look in Members & roles before you try again.',
        { name }
      )
    : t('quibo.shell.invite.refused', 'Not added: {{reason}}', { reason: error ?? '' })
}

function InviteReady({
  name,
  login,
  code,
  onClose
}: {
  name: string
  login: string
  code: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const setting = `QUIBO_ENGINE_CENTRAL_DSN=postgres://${encodeURIComponent(login)}:${encodeURIComponent(code)}@HOST:5432/DATABASE`
  const { copyText, status } = useClipboardTextCopyFeedback(setting)
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t('quibo.shell.invite.readyTitle', '{{name}} was added', { name })}
        </DialogTitle>
        <DialogDescription>
          {t(
            'quibo.shell.invite.readyDescription',
            'Send them this line privately. It is shown only now, works once and expires in {{hours}} hours.',
            { hours: QUIBO_INVITE_HOURS }
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3 text-xs">
        <code
          data-testid="quibo-invite-setting"
          className="block rounded-md border border-border bg-muted px-3 py-2 font-mono break-all select-text"
        >
          {setting}
        </code>
        <p className="text-muted-foreground">
          {t(
            'quibo.shell.invite.readyHost',
            'Quibo does not know the address of your central database. Replace HOST, the port and DATABASE before you send it.'
          )}
        </p>
        <p className="text-muted-foreground">
          {t(
            'quibo.shell.invite.readyUse',
            'They set it for the Quibo Engine on their computer. Its first start signs them in and replaces the code.'
          )}
        </p>
        {status === 'failed' ? (
          <p role="alert" className="text-destructive">
            {t('quibo.shell.invite.copyFailed', 'Could not copy it. Select the line and copy it.')}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => void copyText()}>
          {status === 'copied' ? <Check /> : <Copy />}
          {status === 'copied'
            ? t('quibo.shell.invite.copied', 'Copied')
            : t('quibo.shell.invite.copy', 'Copy line')}
        </Button>
        <Button type="button" onClick={onClose}>
          {t('quibo.shell.invite.done', 'Done')}
        </Button>
      </DialogFooter>
    </>
  )
}

/** Adds a person to the organisation and shows the code that signs them in. */
export function QuiboInviteDialog({
  target,
  orgName,
  isOwner,
  onClose
}: {
  target: RuntimeClientTarget
  orgName: string
  /** Only an owner may add an owner. */
  isOwner: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [name, setName] = useState('')
  const [role, setRole] = useState<QuiboInviteRole>('member')
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [ready, setReady] = useState<{ login: string; code: string } | null>(null)
  const nameField = useRequiredField(name)
  const roles = QUIBO_INVITE_ROLES.filter((entry) => entry !== 'owner' || isOwner)
  const person = name.trim()
  /** Added, so another try only makes the code. */
  const memberId = problem && 'memberId' in problem ? problem.memberId : undefined
  const locked = saving || memberId !== undefined

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!nameField.validate() || saving) {
      return
    }
    setSaving(true)
    const result = await inviteQuiboMemberRpc(target, { orgName, name: person, role, memberId })
    setSaving(false)
    if (result.ok) {
      setReady(result)
    } else {
      // Why: a lost answer to the second step must not make the next try add the person again.
      setProblem(memberId ? { memberId, ...result } : result)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent
        scrollable
        data-testid="quibo-invite"
        // The code cannot be shown again, so a stray click must not close it.
        onInteractOutside={(event) => ready && event.preventDefault()}
        onEscapeKeyDown={(event) => ready && event.preventDefault()}
      >
        {ready ? (
          <InviteReady name={person} {...ready} onClose={onClose} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t('quibo.shell.invite.title', 'Invite people')}</DialogTitle>
              <DialogDescription>
                {t(
                  'quibo.shell.invite.description',
                  'Adds a person to {{organisation}} and makes a sign-in code for its central database. Quibo sends nothing; you give them the code.',
                  { organisation: orgName }
                )}
              </DialogDescription>
            </DialogHeader>
            <form id={id} className="space-y-4" onSubmit={(event) => void submit(event)} noValidate>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-name`}>{t('quibo.shell.invite.name', 'Name')}</Label>
                <Input
                  id={`${id}-name`}
                  autoFocus
                  autoComplete="off"
                  maxLength={200}
                  value={name}
                  disabled={locked}
                  onChange={(event) => setName(event.target.value)}
                  {...nameField.props}
                />
                {nameField.hint}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-role`}>{t('quibo.shell.invite.role', 'Role')}</Label>
                <Select
                  value={role}
                  disabled={locked}
                  onValueChange={(value) =>
                    setRole(roles.find((entry) => entry === value) ?? 'member')
                  }
                >
                  <SelectTrigger id={`${id}-role`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {roles.map((entry) => (
                      <SelectItem key={entry} value={entry}>
                        {orgRoleLabel(t, entry)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {problem ? (
                <p role="alert" className="text-xs text-destructive">
                  {problemText(problem, person, t)}
                </p>
              ) : null}
            </form>
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
                {memberId
                  ? t('quibo.shell.invite.close', 'Close')
                  : t('quibo.shell.invite.cancel', 'Cancel')}
              </Button>
              <Button type="submit" form={id} disabled={saving}>
                {saving ? <LoadingSpinner className="size-3.5" /> : null}
                {memberId
                  ? t('quibo.shell.invite.retryCode', 'Make the code again')
                  : t('quibo.shell.invite.submit', 'Add and make code')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
