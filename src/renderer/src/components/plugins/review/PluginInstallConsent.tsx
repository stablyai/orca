import { selectFloatingWorkspaceShortcutsActive } from '@/store/slices/keybindings/floating-workspace-shortcuts-selector'
import {
  inactiveFloatingWorkspaceActionIds,
  isFloatingWorkspaceInSettings
} from '../../../../../shared/settings/floating-workspace-cohort'
import { isPluginReplacedActionDisclosed } from '@/lib/plugins/commands/plugin-command-floating-workspace'
import { useId, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  ShieldAlert,
  type LucideIcon
} from 'lucide-react'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { getIntlLocaleForCopy } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { Button } from '../../ui/button'
import { Collapse } from '../../ui/collapse'
import { SecuritySurface } from '../../ui/security-surface'
import {
  pluginCapabilityScopeSummary,
  pluginCapabilityDescription,
  shownPluginCapabilities
} from '../presentation/plugin-capability-presentation'
import { formatKeybindingList } from '../../../../../shared/keybindings/formatting'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { PluginTrust } from '@/store/plugins/installation/plugin-access-profile'
import {
  pluginTrustLabel,
  pluginTrustWarnings
} from '@/store/plugins/installation/plugin-consent-copy'
import { PluginConsentProvenance, type PluginConsentSource } from './PluginConsentProvenance'
import { shadowedKeybindingTitles } from '../presentation/plugin-keybinding-conflicts'
import { PluginVmRecipeConsentPreview } from './PluginVmRecipeConsentPreview'
import type { PluginPageReplacement, PluginPageShortcut } from '../state/use-plugin-page-model'
import { builtInActionTitle } from '../page/PluginCommandReplacementRow'
import {
  PLUGIN_EDITOR_ICON,
  pluginAccessAreaTags,
  pluginCapabilityIcon
} from '../presentation/plugin-capability-icons'

/** The consent section's id, for the header's access badge to jump to. */
export const PLUGIN_CONSENT_ANCHOR_ID = 'plugin-consent'

type PluginInstallConsentProps = {
  trust: PluginTrust
  /** Null until the plugin's own files were read; the button stays off until then. */
  capabilities:
    | readonly {
        kind: string
        description: string
        scope?: {
          accounts?: readonly string[]
          mail?: 'all' | 'inbox'
          calendarIds?: readonly string[]
        }
      }[]
    | null
  /** Shortcuts it binds; any that replace one of yours are named before consent. */
  shortcuts: readonly PluginPageShortcut[] | null
  /** Commands that run in place of Orca's own actions. */
  replacements?: readonly PluginPageReplacement[] | null
  /** Dotted file suffixes its custom editors open and edit. */
  editorFileTypes?: readonly string[] | null
  /** Its files are still being read; no verdict until they are. */
  reading?: boolean
  /** A newer release replaced the one read; its verdict waits for the page to show it. */
  stale?: boolean
  /** Its files couldn't be read, so nothing is known about what it can do. */
  failed?: boolean
  onRetry?: () => void
  /** Installed only: its exact commands, shortcuts and recipe commands. */
  installed: PluginHostListEntry | null
  official: boolean
  publisher: string
  managedByTeams?: string[] | undefined
  source?: PluginConsentSource
  /** The plugin changed since it was last approved, or since this page was opened. */
  changed: boolean
}

function formatFileTypeList(fileTypes: readonly string[]): string {
  // Join in the sentence's own language: plugin packs cannot translate this protected copy.
  const intlLocale = getIntlLocaleForCopy(
    'auto.components.settings.PluginInstallConsent.editsFileTypes'
  )
  try {
    return new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(fileTypes)
  } catch {
    return fileTypes.join(', ')
  }
}

/**
 * What a plugin that runs code or instructions may do: a one-line verdict, the areas it touches,
 * and every permission one click away. On the host's security surface so a plugin theme cannot
 * restyle the decision.
 */
export function PluginInstallConsent({
  trust,
  capabilities: requested,
  shortcuts,
  replacements,
  editorFileTypes,
  reading = false,
  stale = false,
  failed = false,
  onRetry,
  installed,
  official,
  publisher,
  managedByTeams,
  source,
  changed
}: PluginInstallConsentProps): React.JSX.Element {
  const t = useTranslate()
  const headingId = useId()
  const listId = useId()
  const [listOpen, setListOpen] = useState(false)
  const capabilities = requested ? shownPluginCapabilities(requested, trust) : null
  const ready = capabilities !== null
  // Why: the listing's capabilities arrive before its files are read; no verdict until then.
  const settled = ready && !reading && !failed && !stale
  const overrides = useAppStoreKey('keybindings')
  const floatingWorkspaceShortcutsActive = useAppStore(selectFloatingWorkspaceShortcutsActive)
  const floatingWorkspaceInSettings = useAppStoreKey('settings', (settings) =>
    isFloatingWorkspaceInSettings(settings)
  )
  const platform = getShortcutPlatform()
  const conflicts = (shortcuts ?? []).flatMap((shortcut) => {
    const replaced = shadowedKeybindingTitles(
      shortcut.key,
      platform,
      overrides,
      inactiveFloatingWorkspaceActionIds(floatingWorkspaceShortcutsActive)
    )
    return replaced.length > 0 ? [{ ...shortcut, replaced }] : []
  })
  const disclosedReplacements = (replacements ?? []).filter((replacement) =>
    isPluginReplacedActionDisclosed(replacement.action, floatingWorkspaceInSettings)
  )
  const warnings = pluginTrustWarnings(trust, t)
  const editorOnly = !trust.worker && !trust.declarative && (editorFileTypes?.length ?? 0) > 0
  // Why settled: an unread listing's worker flag is the catalog's word, not the files'.
  const fullAccess = trust.worker && settled
  const title = fullAccess
    ? t(
        'auto.components.settings.PluginInstallConsent.fullAccessTitle',
        'Full access, like any app you install'
      )
    : trust.worker
      ? t(
          'auto.components.settings.PluginInstallConsent.accessUnconfirmed',
          'Access not confirmed yet'
        )
      : editorOnly
        ? t(
            'auto.components.settings.pluginConsentCopy.opensAndEditsFiles',
            'Opens and edits files'
          )
        : pluginTrustLabel(trust, t)
  // Why the first warning is replaced: the title already says "Full access"; the rest stays.
  const leadLines = !trust.worker
    ? null
    : fullAccess
      ? [
          t(
            'auto.components.settings.PluginInstallConsent.fullAccessSummary',
            'Runs its own code. It can read your files, use your saved logins, SSH keys and the network, run other programs, and control Orca, including your terminals and agents. Updates can change its code.'
          ),
          ...warnings.slice(1)
        ]
      : warnings.slice(1)
  const shownLeadLines = leadLines ?? [
    ...warnings,
    // Why settled: before its files are read, a plugin that runs code may still look sandboxed.
    ...(settled
      ? [
          t(
            'auto.components.settings.PluginInstallConsent.updatesKeepApproval',
            'Updates ask again only for new access'
          )
        ]
      : [])
  ]
  const fileTypes = editorFileTypes ?? []
  const permissionCount = (capabilities?.length ?? 0) + (fileTypes.length > 0 ? 1 : 0)
  const tags =
    settled && capabilities
      ? pluginAccessAreaTags(
          capabilities.map((capability) => capability.kind),
          fileTypes,
          t
        )
      : []
  const LeadIcon = fullAccess ? AlertTriangle : ShieldAlert
  return (
    <SecuritySurface>
      <section
        id={PLUGIN_CONSENT_ANCHOR_ID}
        aria-labelledby={headingId}
        data-plugin-consent=""
        className="mt-6 scroll-mt-4"
      >
        <h3
          id={headingId}
          tabIndex={-1}
          className="mb-2 px-0.5 text-2xs font-semibold tracking-[0.05em] text-muted-foreground uppercase outline-none"
        >
          {t('auto.components.settings.PluginDetailSections.access', 'Can access')}
        </h3>
        <div className="@container/consent overflow-hidden rounded-xl border border-border/50 bg-card text-card-foreground shadow-xs">
          <div className="flex gap-2.5 px-3.5 pt-3 pb-3">
            <LeadIcon
              aria-hidden="true"
              data-tone={fullAccess ? 'warning' : 'default'}
              className="mt-0.5 size-4 shrink-0 text-muted-foreground data-[tone=warning]:text-status-warning-text"
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{title}</p>
              {shownLeadLines.map((line) => (
                <p key={line} className="mt-0.5 text-xs leading-5 text-muted-foreground">
                  {line}
                </p>
              ))}
            </div>
          </div>
          <ConsentNotices
            changed={changed}
            conflicts={conflicts}
            replacements={disclosedReplacements}
            reading={reading || !ready}
            failed={failed}
            onRetry={onRetry}
            platform={platform}
          />
          {installed ? (
            <div className="px-3.5 pb-3 text-sm">
              <PluginVmRecipeConsentPreview recipes={installed.vmRecipes ?? []} />
            </div>
          ) : null}
          <Collapse open={tags.length > 0}>
            <ul className="flex flex-wrap gap-1.5 px-3.5 pb-3 pl-[2.375rem] @max-md/consent:pl-3.5">
              {tags.map((tag) => (
                <li
                  key={tag.key}
                  className="inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-md border border-border bg-muted/50 px-2 py-0.5 text-xs break-words"
                >
                  <tag.icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  {tag.label}
                </li>
              ))}
            </ul>
          </Collapse>
          <div className="flex min-h-9 flex-wrap items-center gap-2 border-t border-border px-2 py-1">
            {settled && permissionCount > 0 ? (
              <Button
                variant="ghost-muted"
                size="xs"
                aria-expanded={listOpen}
                aria-controls={listOpen ? listId : undefined}
                onClick={() => setListOpen((open) => !open)}
              >
                {t(
                  'auto.components.settings.PluginInstallConsent.allPermissions',
                  'All {{count}} permissions',
                  { count: permissionCount, defaultValue_one: '{{count}} permission' }
                )}
                {listOpen ? <ChevronDown /> : <ChevronRight />}
              </Button>
            ) : settled ? (
              <span className="flex items-center gap-1.5 px-1.5 text-xs text-muted-foreground">
                <Check className="size-3.5" aria-hidden="true" />
                {t(
                  'auto.components.settings.PluginInstallConsent.noOtherAccess',
                  'No other access'
                )}
              </span>
            ) : null}
            <div className="ml-auto">
              <PluginConsentProvenance
                official={official}
                publisher={publisher}
                managedByTeams={managedByTeams}
                source={source}
              />
            </div>
          </div>
          <Collapse open={listOpen && settled}>
            {capabilities ? (
              <ul
                id={listId}
                tabIndex={0}
                aria-label={t(
                  'auto.components.settings.PluginInstallConsent.permissionsList',
                  'Permissions'
                )}
                className="scrollbar-sleek max-h-44 overflow-y-auto border-t border-border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                {fileTypes.length > 0 ? (
                  <PermissionRow icon={PLUGIN_EDITOR_ICON}>
                    {t(
                      'auto.components.settings.PluginInstallConsent.editsFileTypes',
                      'Opens and edits {{value0}} files in Orca. It can read the files it opens.',
                      { value0: formatFileTypeList(fileTypes) }
                    )}
                  </PermissionRow>
                ) : null}
                {capabilities.map((capability) => (
                  <PermissionRow
                    key={capability.kind}
                    icon={pluginCapabilityIcon(capability.kind)}
                    title={capability.kind}
                  >
                    {pluginCapabilityDescription(capability.kind, capability.description, t)}
                    {pluginCapabilityScopeSummary(capability) ? (
                      <span className="block text-muted-foreground">
                        {pluginCapabilityScopeSummary(capability)}
                      </span>
                    ) : null}
                  </PermissionRow>
                ))}
              </ul>
            ) : null}
          </Collapse>
        </div>
      </section>
    </SecuritySurface>
  )
}

function PermissionRow({
  icon: Icon,
  title,
  children
}: {
  icon: LucideIcon
  title?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <li
      title={title}
      className="flex min-h-8 items-center gap-2.5 border-t border-border px-3.5 py-1.5 text-xs leading-[18px] text-foreground/90 first:border-t-0"
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0">{children}</span>
    </li>
  )
}

/** States that must be read before deciding; never folded into the permission list. */
function ConsentNotices({
  changed,
  conflicts,
  replacements,
  reading,
  failed,
  onRetry,
  platform
}: {
  changed: boolean
  conflicts: readonly (PluginPageShortcut & { replaced: string[] })[]
  replacements: readonly PluginPageReplacement[]
  reading: boolean
  failed: boolean
  onRetry?: () => void
  platform: ReturnType<typeof getShortcutPlatform>
}): React.JSX.Element {
  const t = useTranslate()
  const loading = reading && !failed
  const hasNotices = changed || conflicts.length > 0 || replacements.length > 0 || loading || failed
  return (
    <Collapse open={hasNotices}>
      <div className="space-y-1.5 px-3.5 pb-3 pl-[2.375rem] text-xs leading-5 @max-md/consent:pl-3.5">
        {changed ? (
          <p className="rounded-md bg-muted px-2.5 py-1.5">
            {t(
              'auto.components.settings.PluginConsentDialog.reconsent',
              'Changed since you approved it'
            )}
          </p>
        ) : null}
        {conflicts.map((conflict) => (
          <p key={conflict.key} className="flex items-start gap-1.5 text-status-warning-text">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {t(
                'auto.components.settings.PluginInstallConsent.replacesShortcut',
                '{{value0}} ({{value1}}) replaces your shortcut for {{value2}}.',
                {
                  value0: formatKeybindingList([conflict.key], platform),
                  value1: conflict.command,
                  value2: conflict.replaced.join(', ')
                }
              )}
            </span>
          </p>
        ))}
        {replacements.map((replacement) => (
          <p key={replacement.action} className="flex items-start gap-1.5 text-status-warning-text">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {t(
                'auto.components.settings.PluginInstallConsent.replacesAction',
                '{{value0}} runs instead of Orca’s {{value1}}. You can switch it back in its plugin page.',
                { value0: replacement.command, value1: builtInActionTitle(replacement.action) }
              )}
            </span>
          </p>
        ))}
        {loading ? (
          <p className="flex items-center gap-1.5 text-muted-foreground">
            <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
            {t(
              'auto.components.settings.PluginDetailSections.accessLoading',
              'Reading the plugin…'
            )}
          </p>
        ) : failed ? (
          <p className="flex items-center gap-1.5 text-status-warning-text">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="flex-1">
              {t(
                'auto.components.settings.PluginDetailSections.accessFailed',
                'Couldn’t read its access'
              )}
            </span>
            {onRetry ? (
              <Button variant="ghost" size="xs" onClick={onRetry}>
                {t('auto.components.settings.PluginDetailSections.retry', 'Retry')}
              </Button>
            ) : null}
          </p>
        ) : null}
      </div>
    </Collapse>
  )
}
