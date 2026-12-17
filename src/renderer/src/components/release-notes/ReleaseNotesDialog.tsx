import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { cn } from '@/lib/class-names'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs'
import { getBuiltInAppIconUrl } from '../settings/appearance/app-icon-urls'
import type {
  ReleaseNotesEntry,
  ReleaseNotesKind,
  VersionReleaseNotes
} from '../../../../shared/release-notes/release-notes-types'
import { useReleaseNotesDialogStore } from './release-notes-dialog-store'
import { releaseNotesIcon } from './release-notes-icons'

const KIND_ORDER: readonly ReleaseNotesKind[] = ['new', 'improvement', 'fix']

const HIGHLIGHT_TINTS = [
  'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  'bg-violet-500/15 text-violet-700 dark:text-violet-300'
] as const

const KIND_TAG_CLASS: Record<ReleaseNotesKind, string> = {
  new: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  improvement: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  fix: 'bg-muted text-muted-foreground'
}

function kindHeading(kind: ReleaseNotesKind, t: Translate): string {
  switch (kind) {
    case 'new':
      return t('releaseNotes.section.new', 'New')
    case 'improvement':
      return t('releaseNotes.section.improvements', 'Improvements')
    case 'fix':
      return t('releaseNotes.section.fixes', 'Fixes')
  }
}

function kindTag(kind: ReleaseNotesKind, t: Translate): string {
  switch (kind) {
    case 'new':
      return t('releaseNotes.tag.new', 'New')
    case 'improvement':
      return t('releaseNotes.tag.improvement', 'Improvement')
    case 'fix':
      return t('releaseNotes.tag.fix', 'Fix')
  }
}

function EntryList({ entries }: { entries: ReleaseNotesEntry[] }): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {KIND_ORDER.map((kind) => {
        const items = entries.filter((entry) => entry.kind === kind)
        if (items.length === 0) {
          return null
        }
        return (
          <section key={kind}>
            <h3 className="mt-3.5 mb-1.5 text-2xs font-semibold tracking-wider text-muted-foreground uppercase first:mt-0">
              {kindHeading(kind, t)}
            </h3>
            <ul>
              {items.map((entry) => (
                <li
                  key={`${entry.origin}:${entry.text}`}
                  className="flex gap-2.5 py-1.5 text-[13px] leading-snug"
                >
                  <span
                    className={cn(
                      'mt-px h-fit flex-none rounded-[5px] px-1.5 py-0.5 text-3xs font-semibold',
                      KIND_TAG_CLASS[kind]
                    )}
                  >
                    {kindTag(kind, t)}
                  </span>
                  <span className="min-w-0 flex-1 select-text">{entry.text}</span>
                  <span className="flex-none text-xs text-muted-foreground">
                    {entry.origin === 'orca'
                      ? t('releaseNotes.origin.orca', 'Orca')
                      : t('releaseNotes.origin.topo', 'Topo')}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </>
  )
}

function Highlights({ release }: { release: VersionReleaseNotes }): React.JSX.Element {
  return (
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      {release.content.highlights.map((highlight, index) => {
        const Icon = releaseNotesIcon(highlight.icon)
        return (
          <div key={highlight.title} className="rounded-lg border border-border bg-card p-3">
            <div
              className={cn(
                'mb-2 grid size-7 place-items-center rounded-md',
                HIGHLIGHT_TINTS[index % HIGHLIGHT_TINTS.length]
              )}
            >
              <Icon className="size-4" />
            </div>
            <div className="mb-0.5 text-[13px] font-semibold">{highlight.title}</div>
            {highlight.description ? (
              <p className="text-xs leading-relaxed text-muted-foreground">
                {highlight.description}
              </p>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

export function ReleaseNotesDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const notes = useReleaseNotesDialogStore((s) => s.notes)
  const close = useReleaseNotesDialogStore((s) => s.close)
  const appIcon = useAppStoreKey('settings', (settings) => settings?.appIcon)
  const showOnUpdate = useAppStoreKey(
    'settings',
    (settings) => settings?.releaseNotesShowOnUpdate !== false
  )
  const updateSettings = appStoreActions.updateSettings
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null)
  const [tab, setTab] = useState<'highlights' | 'all' | null>(null)

  const release = notes.find((note) => note.version === selectedVersion) ?? notes[0]
  if (!release) {
    return null
  }
  const hasHighlights = release.content.highlights.length > 0
  const activeTab = hasHighlights ? (tab ?? 'highlights') : 'all'
  const publishedDate = release.publishedAt
    ? uiDateTimeFormat({ day: 'numeric', month: 'short', year: 'numeric' }, intlLocale).format(
        new Date(release.publishedAt)
      )
    : null

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent size="flush" className="overflow-hidden sm:max-w-[560px]">
        <div className="relative bg-[radial-gradient(120%_140%_at_0%_0%,color-mix(in_srgb,var(--primary)_16%,transparent),transparent_60%),radial-gradient(120%_140%_at_100%_0%,color-mix(in_srgb,var(--chart-2)_16%,transparent),transparent_60%)] px-[22px] pt-[22px] pb-[18px]">
          <div className="flex items-center gap-2.5">
            <img
              src={getBuiltInAppIconUrl(appIcon)}
              alt=""
              className="size-10 flex-none rounded-xl border border-border bg-card shadow-xs"
            />
            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">
                {publishedDate
                  ? t('releaseNotes.eyebrowWithDate', "What's new · {{date}}", {
                      date: publishedDate
                    })
                  : t('releaseNotes.eyebrow', "What's new")}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2.5">
                <DialogTitle>{t('releaseNotes.title', 'Topo was updated')}</DialogTitle>
                <span className="rounded-full bg-primary px-[7px] py-1 font-mono text-2xs leading-none font-semibold text-primary-foreground">
                  v{release.version}
                </span>
              </div>
            </div>
          </div>
          {release.content.summary ? (
            <DialogDescription className="mt-3.5">{release.content.summary}</DialogDescription>
          ) : (
            <DialogDescription className="sr-only">
              {t('releaseNotes.srDescription', 'Changes in this Topo version.')}
            </DialogDescription>
          )}
          {notes.length > 1 ? (
            <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {t('releaseNotes.missed', 'You also missed:')}
              {notes.map((note) => (
                <button
                  key={note.version}
                  type="button"
                  aria-pressed={note.version === release.version}
                  onClick={() => {
                    setSelectedVersion(note.version)
                    setTab(null)
                  }}
                  className={cn(
                    'rounded-md border border-border px-[7px] py-[3px] font-mono text-2xs font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    note.version === release.version
                      ? 'border-transparent bg-foreground text-background'
                      : 'bg-background text-foreground hover:bg-accent hover:text-accent-foreground'
                  )}
                >
                  {note.version}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(value) => setTab(value === 'all' ? 'all' : 'highlights')}
        >
          <div className="border-b border-border px-[22px]">
            <TabsList variant="line" size="header" className="h-9">
              {hasHighlights ? (
                <TabsTrigger value="highlights">
                  {t('releaseNotes.tab.highlights', 'Highlights')}
                </TabsTrigger>
              ) : null}
              <TabsTrigger value="all">
                {t('releaseNotes.tab.all', 'All')}
                <span className="rounded-full bg-muted px-1.5 text-2xs text-muted-foreground">
                  {release.content.entries.length}
                </span>
              </TabsTrigger>
            </TabsList>
          </div>
          <div className="scrollbar-sleek max-h-[340px] overflow-y-auto px-[22px] pt-4 pb-4">
            {hasHighlights ? (
              <TabsContent value="highlights">
                <Highlights release={release} />
              </TabsContent>
            ) : null}
            <TabsContent value="all">
              <EntryList entries={release.content.entries} />
            </TabsContent>
          </div>
        </Tabs>

        <div className="flex flex-wrap items-center gap-2.5 border-t border-border bg-[color-mix(in_srgb,var(--muted)_45%,transparent)] px-[22px] py-3.5">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Checkbox
              checked={showOnUpdate}
              onCheckedChange={(checked) => {
                void updateSettings({ releaseNotesShowOnUpdate: checked === true }).catch(
                  console.error
                )
              }}
            />
            {t('releaseNotes.showOnUpdate', 'Show after every update')}
          </label>
          <span className="flex-1" />
          <Button variant="outline" onClick={(event) => openAppHttpLink(release.url, { event })}>
            <ExternalLink />
            {t('releaseNotes.viewOnGitHub', 'View on GitHub')}
          </Button>
          <Button onClick={close} autoFocus>
            {t('releaseNotes.gotIt', 'Got it')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export default ReleaseNotesDialog
