import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getSystemPrefersDark } from '@/lib/terminal/appearance/terminal-theme'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { appStoreActions } from '@/store/actions'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { terminalConfigImportSettingsUpdate } from '#shared/terminal/appearance/terminal-config-import-preview'
import type { TerminalConfigImportPreview } from '#shared/terminal/appearance/terminal-config-import-preview'
import {
  hasImportableSettings,
  humanFields,
  trackGhosttyDiscovered,
  type DiscoveryState
} from './ghostty-discovery'

type GhosttyImportTarget = {
  /** The look later picks start from. */
  lookBaseline: GlobalSettings | null
  onLookBaselineChange: (settings: GlobalSettings) => void
  onThemeChange: (theme: GlobalSettings['theme']) => void
}

async function importGhosttySettings(
  preview: TerminalConfigImportPreview,
  settings: GlobalSettings,
  {
    lookBaseline,
    onLookBaselineChange,
    onThemeChange,
    mountedRef,
    t,
    setDiscovery,
    setImporting
  }: GhosttyImportTarget & {
    mountedRef: { readonly current: boolean }
    t: Translate
    setDiscovery: (discovery: DiscoveryState) => void
    setImporting: (importing: boolean) => void
  }
): Promise<void> {
  try {
    const resolved = preview.found ? preview : await window.api.settings.previewGhosttyImport()
    if (!hasImportableSettings(resolved)) {
      if (mountedRef.current) {
        toast.info(
          t(
            'auto.components.onboarding.ThemeStep.16a9f0446a',
            'No Ghostty settings found to import'
          )
        )
      }
      track('onboarding_ghostty_import_failed', { reason: 'empty_diff' })
      return
    }
    const imported = terminalConfigImportSettingsUpdate(settings, resolved, getSystemPrefersDark())
    // Why: a failed settings save must reach the catch instead of marking the import applied.
    await appStoreActions.updateSettingsOrThrow(imported)
    // Why: later look picks start from the imported terminal, not the one it replaced.
    if (mountedRef.current) {
      onLookBaselineChange({ ...(lookBaseline ?? settings), ...imported })
    }
    // Sync the controller’s local theme so Continue cannot overwrite the imported theme.
    if (resolved.diff.theme && mountedRef.current) {
      onThemeChange(resolved.diff.theme)
    }
    const importedFields = humanFields(resolved.diff)
    if (mountedRef.current) {
      setDiscovery({ status: 'imported', fields: importedFields })
    }
    trackGhosttyDiscovered('imported', importedFields.length)
  } catch (err) {
    if (mountedRef.current) {
      toast.error(
        t('auto.components.onboarding.ThemeStep.699ddf83c2', 'Failed to import Ghostty settings'),
        {
          description: readIpcErrorDetail(err) ?? String(err)
        }
      )
    }
    track('onboarding_ghostty_import_failed', { reason: 'unknown' })
  } finally {
    if (mountedRef.current) {
      setImporting(false)
    }
  }
}

/** Looks for a Ghostty config on mount; imports it only when asked. */
export function useGhosttyImport({
  settings,
  lookBaseline,
  onLookBaselineChange,
  onThemeChange
}: GhosttyImportTarget & { settings: GlobalSettings | null }) {
  const t = useTranslate()
  const [importing, setImporting] = useState(false)
  const [discovery, setDiscovery] = useState<DiscoveryState>({ status: 'idle' })
  const mountedRef = useMountedRef()

  // Preview on mount for discovery; apply settings only after explicit Import.
  useEffect(() => {
    // Import is macOS-only; skip other platforms’ IPC/telemetry so absence rates reflect eligible hosts.
    if (!navigator.userAgent.includes('Mac')) {
      return
    }
    let cancelled = false
    setDiscovery({ status: 'detecting' })
    void window.api.settings
      .previewGhosttyImport()
      .then((preview) => {
        if (cancelled) {
          return
        }
        // Empty diffs can mean matching settings or unsupported keys; hide without claiming which.
        if (!hasImportableSettings(preview)) {
          setDiscovery({ status: 'absent' })
          trackGhosttyDiscovered('absent', 0)
          return
        }
        const fields = humanFields(preview.diff)
        setDiscovery({ status: 'found', preview, fields })
        trackGhosttyDiscovered('found', fields.length)
      })
      .catch(() => {
        if (cancelled) {
          return
        }
        setDiscovery({ status: 'absent' })
        trackGhosttyDiscovered('absent', 0)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const importGhostty = async (preview: TerminalConfigImportPreview) => {
    if (!settings || importing) {
      return
    }
    // Track after the busy guard so ignored double-clicks cannot inflate import attempts.
    track('onboarding_ghostty_import_clicked', {})
    setImporting(true)
    await importGhosttySettings(preview, settings, {
      lookBaseline,
      mountedRef,
      t,
      onLookBaselineChange,
      onThemeChange,
      setDiscovery,
      setImporting
    })
  }

  return { discovery, importing, importGhostty }
}
