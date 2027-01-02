import { useEffect, useState } from 'react'
import { FolderOpen, Puzzle, RotateCw, Settings2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type {
  BrowserExtensionActionResult,
  BrowserExtensionListing,
  BrowserExtensionListResult
} from '#shared/browser/extensions/browser-extension-types'
import { useTranslate } from '@/i18n/use-translate'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import { browserExtensionFailureMessage } from './browser-extension-failure-message'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { describeUnsupportedBrowserExtensionFeatures } from '../../../browser-pane/assemble-chrome/extensions/browser-extension-permission-messages'
import { browserExtensionRemovalDescription } from '../../../browser-pane/assemble-chrome/extensions/browser-extension-removal-description'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../../section-layout/SettingsGroup'
import { cn } from '@/lib/class-names'
import { Switch } from '@/components/ui/switch'
import { getBrowserExtensionsSearchEntry } from './browser-extensions-search'
import { BrowserExtensionsWebStoreInstall } from './BrowserExtensionsWebStoreInstall'

type BrowserExtensionsSectionProps = {
  profileId: string
  profileLabel: string
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

function ExtensionRow({
  extension,
  busy,
  onToggle,
  onOpenOptions,
  onReload,
  onReviewUpdate,
  onRemove
}: {
  extension: BrowserExtensionListing
  busy: boolean
  onToggle: () => void
  onOpenOptions: () => void
  onReload: () => void
  onReviewUpdate: () => void
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const unsupported = describeUnsupportedBrowserExtensionFeatures(extension.permissions, t)
  const sourceLabel =
    extension.source === 'unpacked'
      ? t('settings.browser.extensions.sourceUnpacked', 'Unpacked')
      : t('settings.browser.extensions.sourceWebStore', 'Chrome Web Store')
  return (
    <div className="flex w-full items-center gap-3 rounded-md border border-border/70 px-3 py-2.5">
      {extension.iconDataUrl ? (
        <img src={extension.iconDataUrl} alt="" className="size-6 shrink-0 rounded-sm" />
      ) : (
        <Puzzle className="size-6 shrink-0 text-muted-foreground" />
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{extension.name}</div>
        <p className="truncate text-2xs text-muted-foreground">
          {extension.version} · {sourceLabel}
        </p>
        {extension.heldUpdateVersion ? (
          <p className="text-2xs text-muted-foreground">
            {t(
              'settings.browser.extensions.heldUpdate',
              'Version {{version}} is waiting for more access.',
              { version: extension.heldUpdateVersion }
            )}
          </p>
        ) : null}
        {unsupported ? <p className="text-2xs text-muted-foreground">{unsupported}</p> : null}
        {extension.loadError ? (
          <p className="text-2xs break-words text-destructive">
            {t('settings.browser.extensions.loadError', 'Could not start: {{error}}', {
              error: extension.loadError
            })}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {extension.heldUpdateVersion ? (
          <Button variant="outline" size="xs" onClick={onReviewUpdate} disabled={busy}>
            {t('settings.browser.extensions.reviewAccess', 'Review access')}
          </Button>
        ) : null}
        {extension.hasOptionsPage && extension.enabled ? (
          <Button variant="ghost" size="xs" onClick={onOpenOptions} disabled={busy}>
            <Settings2 className="size-3" />
            {t('settings.browser.extensions.options', 'Options')}
          </Button>
        ) : null}
        <Switch
          checked={extension.enabled}
          disabled={busy}
          aria-label={t('settings.browser.extensions.toggleLabel', 'Turn {{name}} on or off', {
            name: extension.name
          })}
          onCheckedChange={onToggle}
        />
        {extension.source === 'unpacked' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={onReload}
                disabled={busy}
                aria-label={t('settings.browser.extensions.reload', 'Reload from folder')}
              >
                <RotateCw />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('settings.browser.extensions.reload', 'Reload from folder')}
            </TooltipContent>
          </Tooltip>
        ) : null}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={onRemove}
              disabled={busy}
              aria-label={t('settings.browser.extensions.remove', 'Remove')}
            >
              <Trash2 />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t('settings.browser.extensions.remove', 'Remove')}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}

export function BrowserExtensionsSection({
  profileId,
  profileLabel,
  settings,
  updateSettings
}: BrowserExtensionsSectionProps): React.JSX.Element {
  const t = useTranslate()
  const blocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserExtensions)
  const enabled = !blocked && settings.browserExtensionsEnabled !== false
  const developerMode = settings.browserExtensionsDeveloperMode === true
  const confirm = useConfirmationDialog()
  const entry = getBrowserExtensionsSearchEntry()
  const [listing, setListing] = useState<{
    profileId: string
    result: BrowserExtensionListResult
  } | null>(null)
  const [revision, setRevision] = useState(0)
  const [busyId, setBusyId] = useState<string | null>(null)

  // Why: the store page, the toolbar, updates and failed loads change the list outside Settings.
  useEffect(
    () => window.api.browser.onExtensionsChanged(() => setRevision((value) => value + 1)),
    []
  )

  useEffect(() => {
    let cancelled = false
    void window.api.browser.extensionsList({ profileId }).then((result) => {
      if (!cancelled) {
        setListing({ profileId, result })
      }
    })
    return () => {
      cancelled = true
    }
  }, [profileId, revision])

  const result = listing?.profileId === profileId ? listing.result : null
  const active = result?.active === true

  const run = async (
    busyKey: string,
    action: () => Promise<BrowserExtensionActionResult>
  ): Promise<void> => {
    setBusyId(busyKey)
    try {
      const outcome = await action()
      if (!outcome.ok) {
        toast.error(browserExtensionFailureMessage(t, outcome))
      }
    } finally {
      setBusyId(null)
      setRevision((value) => value + 1)
    }
  }

  const loadUnpacked = async (): Promise<void> => {
    const directory = await window.api.shell.pickDirectory({})
    if (directory) {
      await run('load-unpacked', () =>
        window.api.browser.extensionsLoadUnpacked({ profileId, directory })
      )
    }
  }

  const remove = async (extension: BrowserExtensionListing): Promise<void> => {
    const confirmed = await confirm({
      title: t('settings.browser.extensions.removeTitle', 'Remove {{name}}?', {
        name: extension.name
      }),
      description: browserExtensionRemovalDescription(extension.source),
      confirmLabel: t('settings.browser.extensions.remove', 'Remove'),
      confirmVariant: 'destructive',
      surface: 'security'
    })
    if (confirmed) {
      await run(extension.id, () =>
        window.api.browser.extensionsRemove({ profileId, extensionId: extension.id })
      )
    }
  }

  return (
    <SearchableSetting
      id="browser-extensions"
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3 py-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 grow basis-44 space-y-0.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">
            {blocked
              ? t(
                  'settings.browser.extensions.teamDisabled',
                  'Browser extensions are turned off by your team.'
                )
              : t(
                  'settings.browser.extensions.profileDescription',
                  'Extensions turned on here run in tabs that use the {{profile}} profile.',
                  { profile: profileLabel }
                )}
          </p>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          {enabled ? (
            <Button
              variant="outline"
              size="xs"
              className="h-auto min-h-6 max-w-full whitespace-normal"
              disabled={!active || busyId !== null}
              onClick={() => void loadUnpacked()}
            >
              <FolderOpen className="size-3" />
              {t('settings.browser.extensions.loadUnpacked', 'Load unpacked…')}
            </Button>
          ) : null}
          <Switch
            checked={enabled}
            disabled={blocked}
            aria-label={t(
              'settings.browser.extensions.enabledToggleLabel',
              'Turn browser extensions on or off'
            )}
            onCheckedChange={() => updateSettings({ browserExtensionsEnabled: !enabled })}
          />
        </div>
      </div>
      {enabled ? (
        <div className="space-y-2 rounded-md border border-border/70 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="min-w-0 grow basis-44 space-y-0.5">
              <div className="flex items-center gap-2">
                <Label>
                  {t('settings.browser.extensions.developerMode', 'Developer mode')}
                </Label>
                <span className="text-2xs text-muted-foreground">
                  {developerMode
                    ? t('settings.browser.extensions.developerModeOn', 'On')
                    : t('settings.browser.extensions.developerModeOff', 'Off')}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.browser.extensions.developerModeDescription',
                  'Controls stay available for loading and reloading unpacked extensions and reviewing load errors. Turn on Developer mode to see current extension limitations; switching it leaves user script and local file permissions unchanged.'
                )}
              </p>
            </div>
            <Switch
              checked={developerMode}
              aria-label={t(
                'settings.browser.extensions.developerModeToggleLabel',
                'Turn extension Developer mode on or off'
              )}
              onCheckedChange={() =>
                updateSettings({ browserExtensionsDeveloperMode: !developerMode })
              }
            />
          </div>
          {developerMode ? (
            <p className="text-2xs text-muted-foreground">
              {t(
                'settings.browser.extensions.developerModeLimitations',
                'Not yet supported in Orca: inspecting an extension background worker directly from Extensions settings, and the per-extension Allow User Scripts permission (tracked in #45648 for Chrome 138+ extensions such as ScriptCat).'
              )}
            </p>
          ) : null}
        </div>
      ) : null}
      {enabled ? (
        <BrowserExtensionsWebStoreInstall
          profileId={profileId}
          disabled={!active || busyId !== null}
          onFinished={() => setRevision((value) => value + 1)}
        />
      ) : null}
      {enabled && active && result.extensions.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.browser.extensions.empty',
            'No extensions installed. Add one from the Chrome Web Store above.'
          )}
        </p>
      ) : null}
      {enabled && active && result.extensions.length > 0 ? (
        <div
          className={cn(
            'space-y-2',
            // Past five extensions they scroll under the header, at about five and a half rows.
            result.extensions.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
              'max-h-[22rem] scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain'
          )}
        >
          {result.extensions.map((extension) => (
            <ExtensionRow
              key={extension.id}
              extension={extension}
              busy={busyId !== null}
              onToggle={() =>
                void run(extension.id, () =>
                  window.api.browser.extensionsSetEnabled({
                    profileId,
                    extensionId: extension.id,
                    enabled: !extension.enabled
                  })
                )
              }
              onOpenOptions={() =>
                void run(extension.id, () =>
                  window.api.browser.extensionsOpenOptions({ profileId, extensionId: extension.id })
                )
              }
              onReload={() =>
                void run(extension.id, () =>
                  window.api.browser.extensionsReload({ profileId, extensionId: extension.id })
                )
              }
              onReviewUpdate={() =>
                void run(extension.id, () =>
                  window.api.browser.extensionsReviewUpdate({
                    profileId,
                    extensionId: extension.id
                  })
                )
              }
              onRemove={() => void remove(extension)}
            />
          ))}
        </div>
      ) : null}
    </SearchableSetting>
  )
}
