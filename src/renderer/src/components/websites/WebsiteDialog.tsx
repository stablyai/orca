import { useId, useState } from 'react'
import { Globe, Pencil } from 'lucide-react'
import { WebsiteIcon } from '@/components/plugins/pages/WebsiteIcon'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogDisclosure, DialogError } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  closeWebsiteDialog,
  useWebsiteDialogStore,
  type WebsiteDialogRequest
} from '@/lib/websites/pinned-websites'
import {
  MAX_PINNED_WEBSITE_NAME_LENGTH,
  pinnedWebsiteDisplayUrl,
  type PinnedWebsiteAddress
} from '#shared/browser/pinned-websites'
import {
  openPinnedWebsite,
  useWebsiteForm,
  type WebsiteDraft,
  type WebsiteForm
} from './use-website-form'
import { HistorySuggestions } from './WebsiteDialogParts'
import { WebsiteOptions } from './WebsiteOptions'

function addressProblem(address: PinnedWebsiteAddress, t: Translate): string | null {
  switch (address.kind) {
    case 'not-address':
      return t('websites.address.invalid', 'Enter a website address, like linear.app.')
    case 'too-long':
      return t('websites.address.tooLong', 'This address is too long.')
    case 'blocked-scheme':
      return t(
        'websites.address.blockedScheme',
        'Only web addresses can be pinned. This one starts with “{{scheme}}:”.',
        { scheme: address.scheme }
      )
    case 'credentials':
      return t(
        'websites.address.credentials',
        'Remove the username and password from this address.'
      )
    case 'insecure':
      return t('websites.address.insecure', 'This address isn’t secure.')
    case 'empty':
    case 'ok':
      return null
  }
}

function AddressMessage({ id, form }: { id: string; form: WebsiteForm }): React.JSX.Element | null {
  const t = useTranslate()
  const { address, duplicate } = form
  const problem = addressProblem(address, t)
  if (problem) {
    return (
      <p id={id} role="alert" className="text-xs text-destructive">
        {problem}{' '}
        {address.kind === 'insecure' ? (
          <Button
            type="button"
            variant="link-underlined"
            size="inlineText"
            onClick={() => form.edit(address.httpsUrl)}
          >
            {t('websites.address.useHttps', 'Use https instead')}
          </Button>
        ) : null}
      </p>
    )
  }
  return duplicate ? (
    <p id={id} role="alert" className="text-xs text-status-warning-text">
      {t('websites.address.duplicate', '{{name}} is already pinned.', { name: duplicate.name })}{' '}
      <Button
        type="button"
        variant="link-underlined"
        size="inlineText"
        onClick={() => openPinnedWebsite(duplicate.id)}
      >
        {t('websites.address.openIt', 'Open it')}
      </Button>
    </p>
  ) : null
}

function AddressField({ form }: { form: WebsiteForm }): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const messageId = useId()
  const wrong = addressProblem(form.address, t) !== null
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} variant="dialog-field" className={form.saved ? '' : 'sr-only'}>
        {t('websites.address.label', 'Address')}
      </Label>
      <div className="relative">
        <Globe
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          id={id}
          autoFocus
          inset="leadingIcon"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={form.text}
          onChange={(event) => form.edit(event.target.value)}
          placeholder={t('websites.address.placeholder', 'Paste a link or type an address')}
          aria-invalid={wrong || undefined}
          aria-describedby={wrong || form.duplicate ? messageId : undefined}
        />
      </div>
      <AddressMessage id={messageId} form={form} />
    </div>
  )
}

/** How the site will look on the rail, with its name to edit in place. */
function WebsitePreview({
  draft,
  form
}: {
  draft: WebsiteDraft
  form: WebsiteForm
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const rename = t('websites.rename', 'Rename')
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 p-3">
      <div className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-border bg-background">
        <WebsiteIcon
          site={draft}
          size={26}
          className={cn(form.looking && 'motion-safe:animate-pulse')}
        />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Input
          id={id}
          variant="name"
          surface="embedded"
          aria-label={t('websites.name', 'Name')}
          maxLength={MAX_PINNED_WEBSITE_NAME_LENGTH}
          value={draft.name}
          onChange={(event) => form.choose({ name: event.target.value })}
        />
        <p className="truncate text-xs text-muted-foreground">
          {pinnedWebsiteDisplayUrl(draft.url)}
        </p>
      </div>
      <label
        htmlFor={id}
        title={rename}
        className="cursor-text self-start p-1 text-muted-foreground hover:text-foreground"
      >
        <Pencil aria-hidden className="size-3.5" />
      </label>
    </div>
  )
}

function draftNote(form: WebsiteForm, t: Translate): string | null {
  if (form.address.kind === 'ok' && form.address.local) {
    return t(
      'websites.note.local',
      'Opens on this computer. Its icon appears after your first visit.'
    )
  }
  if (form.identity && !form.identity.reached) {
    return t(
      'websites.note.unreached',
      'Orca couldn’t look this site up. You can still pin it: it may need a login or your VPN.'
    )
  }
  return form.saved
    ? null
    : t(
        'websites.note.signIn',
        'Next, sign in on the page or import your login from another browser.'
      )
}

function DraftSection({
  draft,
  form
}: {
  draft: WebsiteDraft
  form: WebsiteForm
}): React.JSX.Element {
  const t = useTranslate()
  const [optionsOpen, setOptionsOpen] = useState(form.saved !== undefined)
  const note = draftNote(form, t)
  return (
    <>
      <WebsitePreview draft={draft} form={form} />
      {note ? <p className="text-xs leading-4.5 text-muted-foreground">{note}</p> : null}
      <DialogDisclosure
        variant="plain"
        label={t('websites.options', 'Options')}
        open={optionsOpen}
        onOpenChange={setOptionsOpen}
      >
        <WebsiteOptions draft={draft} form={form} />
      </DialogDisclosure>
    </>
  )
}

function WebsiteFormContent({ request }: { request: WebsiteDialogRequest }): React.JSX.Element {
  const t = useTranslate()
  const form = useWebsiteForm(request)
  const { saved, draft } = form
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        void form.submit()
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {saved
            ? t('websites.editTitle', 'Edit website')
            : t('websites.pinTitle', 'Pin a website')}
        </DialogTitle>
        {saved ? null : (
          <DialogDescription>
            {t('websites.pinDescription', 'Keep any site one click away, from every workspace.')}
          </DialogDescription>
        )}
      </DialogHeader>
      <AddressField form={form} />
      {form.address.kind === 'empty' ? (
        <HistorySuggestions pinned={form.sites} onPick={form.edit} />
      ) : null}
      {draft ? <DraftSection draft={draft} form={form} /> : null}
      {form.failure ? <DialogError>{form.failure}</DialogError> : null}
      <DialogFooter>
        <DialogCancel />
        <Button type="submit" size="sm" disabled={!form.ready}>
          {saved ? t('websites.save', 'Save') : t('websites.pin', 'Pin')}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** Pins a website, or edits one: the same form either way. */
export default function WebsiteDialog(): React.JSX.Element {
  const open = useWebsiteDialogStore((state) => state.open)
  const request = useWebsiteDialogStore((state) => state.request)
  const session = useWebsiteDialogStore((state) => state.session)
  return (
    <Dialog open={open} onOpenChange={(next) => void (next || closeWebsiteDialog())}>
      <DialogContent
        size="form"
        scrollable
        {...(request.kind === 'edit' ? { 'aria-describedby': undefined } : {})}
      >
        <WebsiteFormContent key={session} request={request} />
      </DialogContent>
    </Dialog>
  )
}
