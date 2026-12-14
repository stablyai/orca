import { useRef, useState } from 'react'
import { useMountedRef } from '../../../../hooks/useMountedRef'
import { terminalConfigImportSettingsUpdate } from '../../../../../../shared/terminal/appearance/terminal-config-import-preview'
import type {
  TerminalConfigImportFormat,
  TerminalConfigImportPreview,
  TerminalConfigImportSource
} from '../../../../../../shared/terminal/appearance/terminal-config-import-preview'
import { getSystemPrefersDark } from '@/lib/terminal/appearance/terminal-theme'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export type UseTerminalConfigImportReturn = {
  format: TerminalConfigImportFormat
  open: boolean
  preview: TerminalConfigImportPreview | null
  loading: boolean
  choosingFile: boolean
  applied: boolean
  applyError: string | null
  handleClick: (format: TerminalConfigImportFormat) => Promise<void>
  handleChooseFile: () => Promise<void>
  handleApply: () => Promise<void>
  handleOpenChange: (open: boolean) => void
}

export function useTerminalConfigImport(
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>,
  // Accept unloaded settings so the parent retains stable hook order; defer applying until settings exist.
  settings: GlobalSettings | null
): UseTerminalConfigImportReturn {
  const t = useTranslate()
  const [format, setFormat] = useState<TerminalConfigImportFormat>('ghostty')
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<TerminalConfigImportPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [choosingFile, setChoosingFile] = useState(false)
  const [applied, setApplied] = useState(false)
  const [applyError, setApplyError] = useState<string | null>(null)
  const mountedRef = useMountedRef()
  // Results from a superseded request (closed modal, newer pick) must not overwrite current state.
  const requestIdRef = useRef(0)

  async function loadPreview(
    previewFormat: TerminalConfigImportFormat,
    source: TerminalConfigImportSource
  ): Promise<void> {
    const requestId = ++requestIdRef.current
    const isCurrent = (): boolean => mountedRef.current && requestId === requestIdRef.current
    // The picker phase keeps the current preview visible instead of flashing a loading state behind it.
    if (source.kind === 'auto') {
      setLoading(true)
    }
    try {
      const result =
        previewFormat === 'kitty'
          ? await window.api.settings.previewKittyImport(source)
          : await window.api.settings.previewGhosttyImport(source)
      // A dismissed picker keeps the preview that was already showing.
      if (isCurrent() && !result.canceled) {
        setPreview(result)
        setApplied(false)
        setApplyError(null)
      }
    } catch (err) {
      const message =
        readIpcErrorDetail(err) ?? t('auto.lib.rateLimits.errors.unknown', 'Unknown error')
      if (isCurrent()) {
        setPreview({ found: false, diff: {}, unsupportedKeys: [], error: message })
      }
    } finally {
      if (isCurrent()) {
        setLoading(false)
      }
    }
  }

  async function handleClick(nextFormat: TerminalConfigImportFormat): Promise<void> {
    setFormat(nextFormat)
    setPreview(null)
    setOpen(true)
    await loadPreview(nextFormat, { kind: 'auto' })
  }

  async function handleChooseFile(): Promise<void> {
    setChoosingFile(true)
    try {
      await loadPreview(format, { kind: 'chooseFile' })
    } finally {
      if (mountedRef.current) {
        setChoosingFile(false)
      }
    }
  }

  async function handleApply(): Promise<void> {
    if (
      applied ||
      choosingFile ||
      !preview?.found ||
      Object.keys(preview.diff).length === 0 ||
      !settings
    ) {
      return
    }
    const requestId = requestIdRef.current
    const merged = terminalConfigImportSettingsUpdate(settings, preview, getSystemPrefersDark())
    setApplyError(null)
    try {
      // Await persistence before marking applied so rejected IPC cannot report success.
      await updateSettings(merged)
      if (mountedRef.current && requestId === requestIdRef.current) {
        setApplied(true)
      }
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : t(
              'auto.components.settings.TerminalConfigImport.applyFailed',
              'Failed to apply settings'
            )
      if (mountedRef.current) {
        setApplyError(message)
      }
    }
  }

  function handleOpenChange(newOpen: boolean): void {
    setOpen(newOpen)
    if (!newOpen) {
      requestIdRef.current++
      setPreview(null)
      setLoading(false)
      setApplied(false)
      setApplyError(null)
    }
  }

  return {
    format,
    open,
    preview,
    loading,
    choosingFile,
    applied,
    applyError,
    handleClick,
    handleChooseFile,
    handleApply,
    handleOpenChange
  }
}
