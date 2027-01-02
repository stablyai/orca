import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronsUpDown, LoaderCircle, RefreshCcw } from 'lucide-react'
import { SparsePresetChooser } from './SparsePresetChooser'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  focusSparseSearchIfOwned,
  parseSparsePresetDirectories,
  resolveSparsePresetDraftState,
  validateSparsePresetName,
  type SparsePresetDraftState
} from '@/components/sparse/sparse-preset-draft'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { SparsePreset } from '#shared/worktree/create-types'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { SparsePresetDraft } from './SparseCheckoutPresetDraftForm'
import { useSparsePresetNameFocus } from './use-sparse-preset-name-focus'
import { SparsePresetInlineEditor } from './SparsePresetInlineEditor'
import { appStoreActions } from '@/store/actions'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { sparsePresetCacheKey } from '@/store/slices/worktrees/create/sparse-presets'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type { SparsePresetDraftState }

type SparseCheckoutPresetSelectProps = {
  repoId: string
  hostId: ExecutionHostId
  presets: SparsePreset[]
  selectedPresetId: string | null
  /** Shown once the picked preset is no longer listed; Create still uses its directories. */
  selectedPresetName?: string | null
  onSelectPreset: (preset: SparsePreset | null) => void
  disabled?: boolean
  /** Held by the form, so an unsaved draft outlives the popover this is in. */
  ownsSparseSave?: (draft: SparsePresetDraft, selected: string | null, savedId?: string) => boolean
  draft: SparsePresetDraft | null
  onDraftChange: (draft: SparsePresetDraft | null) => void
  onDraftStateChange?: (state: SparsePresetDraftState) => void
  labelId: string
}

type PresetLoadState = 'disabled' | 'loading' | 'failed' | 'not-loaded' | 'loaded'

function presetTriggerLabel(
  loadState: PresetLoadState,
  selectedPresetName: string | null,
  t: Translate
): string {
  switch (loadState) {
    case 'disabled':
      return t('auto.components.NewWorkspaceComposerCard.localOnly', 'Local only')
    case 'loading':
      return t('sparsePreset.loading', 'Loading presets...')
    case 'failed':
      return t(
        'auto.components.sparse.SparseCheckoutPresetSelect.a683a4bc8e',
        'Retry loading presets'
      )
    case 'not-loaded':
      return t('auto.components.sparse.SparseCheckoutPresetSelect.16223dde6a', 'Load presets')
    case 'loaded':
      return selectedPresetName ? selectedPresetName : t('sparsePreset.fullShort', 'Full')
  }
}

function PresetTriggerIcon({
  loadState
}: {
  loadState: PresetLoadState
}): React.JSX.Element | null {
  switch (loadState) {
    case 'disabled':
      return null
    case 'loading':
      return <LoaderCircle className="size-3.5 shrink-0 animate-spin opacity-60" />
    case 'failed':
    case 'not-loaded':
      return <RefreshCcw className="size-3.5 shrink-0 opacity-60" />
    case 'loaded':
      return <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" />
  }
}

/** Takes the list's place until the project's presets are loaded. */
function PresetLoadPanel({
  error,
  label,
  onLoad
}: {
  error: string | null
  label: string
  onLoad: () => void
}): React.JSX.Element {
  return (
    <div className="p-1">
      {error ? (
        <div className="px-2 py-1.5 text-[11px] text-destructive">
          <span className="break-words">{error}</span>
        </div>
      ) : null}
      <button
        type="button"
        className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-accent hover:text-accent-foreground"
        onClick={onLoad}
      >
        <RefreshCcw className="size-3.5 text-muted-foreground" />
        <span className="truncate">{label}</span>
      </button>
    </div>
  )
}

export default function SparseCheckoutPresetSelect({
  repoId,
  hostId,
  presets,
  selectedPresetId,
  selectedPresetName: pickedName = null,
  onSelectPreset,
  disabled = false,
  draft,
  ownsSparseSave,
  onDraftChange: setDraft,
  onDraftStateChange,
  labelId
}: SparseCheckoutPresetSelectProps): React.JSX.Element {
  const t = useTranslate()
  const repo = useAppStoreKey('repos', (repos) =>
    repos.find((entry) => repoMatchesHostIdentity(entry, repoId, hostId))
  )
  const cacheKey = sparsePresetCacheKey(repoId, hostId)
  const fetchSparsePresets = appStoreActions.fetchSparsePresets
  const saveSparsePreset = appStoreActions.saveSparsePreset
  const presetsForRepo = useAppStoreEntry('sparsePresetsByRepo', cacheKey)
  const presetsLoadStatus = useAppStoreEntry('sparsePresetsLoadStatusByRepo', cacheKey) ?? 'idle'
  const presetsLoading = presetsLoadStatus === 'loading'
  const presetsLoadError = useAppStoreEntry('sparsePresetsErrorByRepo', cacheKey) ?? null

  const [open, setOpen] = useState(false)
  const [editorOpen, setEditorOpen] = useState(draft !== null)
  const [submitting, setSubmitting] = useState(false)
  const [operationError, setOperationError] = useState<string | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const shouldFocusSearchAfterLoadRef = useRef(false)
  const { setNameInputNode, focusNameInputNextFrame } = useSparsePresetNameFocus(triggerRef)
  const mountedRef = useMountedRef()
  const valueId = `${useId()}value`

  const visiblePresets = presetsForRepo ?? presets
  const presetsLoaded = presetsForRepo !== undefined
  const isLoadingPresets = !disabled && presetsLoading
  const hasPresetLoadError = !disabled && !presetsLoaded && !!presetsLoadError
  const draftState = resolveSparsePresetDraftState(draft, visiblePresets, submitting)

  useEffect(() => {
    onDraftStateChange?.(draftState)
  }, [draftState, onDraftStateChange])
  const dropUnchangedDraft = useLatestHandler(() => {
    if (draftState !== 'unsaved') {
      setDraft(null)
      onDraftStateChange?.('idle')
    }
  })
  useEffect(() => dropUnchangedDraft, [dropUnchangedDraft])

  const finishDraft = useCallback(() => {
    setDraft(null)
    setEditorOpen(false)
    onDraftStateChange?.('idle')
    triggerRef.current?.focus()
  }, [onDraftStateChange, setDraft])

  const dismissEditor = useCallback(() => {
    setEditorOpen(false)
    triggerRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!open || hasPresetLoadError || !presetsLoaded || !shouldFocusSearchAfterLoadRef.current) {
      if (!open || hasPresetLoadError) {
        shouldFocusSearchAfterLoadRef.current = false
      }
      return
    }
    shouldFocusSearchAfterLoadRef.current = false
    const frame = requestAnimationFrame(() =>
      focusSparseSearchIfOwned(contentRef.current, triggerRef.current)
    )
    return () => cancelAnimationFrame(frame)
  }, [hasPresetLoadError, open, presetsLoaded])
  const selectedPresetName = useMemo(
    () => visiblePresets.find((preset) => preset.id === selectedPresetId)?.name ?? pickedName,
    [visiblePresets, selectedPresetId, pickedName]
  )
  const parsedDirectories = draft ? parseSparsePresetDirectories(draft.directoriesText, t) : null
  const trimmedName = draft?.name.trim() ?? ''
  const nameError = draft
    ? validateSparsePresetName(draft.name, visiblePresets, draft.presetId, t)
    : null
  const canSave =
    draft !== null &&
    !submitting &&
    !disabled &&
    presetsLoaded &&
    !nameError &&
    parsedDirectories !== null &&
    !parsedDirectories.error

  const startDraft = useCallback(
    (nextDraft: SparsePresetDraft): void => {
      if (disabled || !presetsLoaded) {
        return
      }
      setOpen(false)
      setOperationError(null)
      setDraft(nextDraft)
      setEditorOpen(true)
      focusNameInputNextFrame()
    },
    [disabled, focusNameInputNextFrame, presetsLoaded, setDraft]
  )

  const startNewPreset = useCallback((): void => {
    startDraft({ editSession: Symbol(), mode: 'new', name: '', directoriesText: '' })
  }, [startDraft])

  const handleRetryLoadPresets = useCallback((): void => {
    if (disabled || presetsLoading) {
      return
    }
    shouldFocusSearchAfterLoadRef.current = true
    setDraft(null)
    setEditorOpen(false)
    void fetchSparsePresets(repoId, hostId)
  }, [disabled, fetchSparsePresets, hostId, presetsLoading, repoId, setDraft])

  const startEditPreset = useCallback(
    (preset: SparsePreset): void => {
      startDraft({
        mode: 'edit',
        presetId: preset.id,
        name: preset.name,
        directoriesText: preset.directories.join('\n')
      })
    },
    [startDraft]
  )

  const handleSaveDraft = useCallback(async (): Promise<void> => {
    if (!draft || !canSave || !parsedDirectories) {
      return
    }
    setSubmitting(true)
    setOperationError(null)
    try {
      const saved = await saveSparsePreset({
        repoId,
        hostId,
        id: draft.presetId,
        name: trimmedName,
        directories: parsedDirectories.directories
      })
      // Closing the popover meanwhile must not leave the saved draft behind.
      if (ownsSparseSave && !ownsSparseSave(draft, selectedPresetId, saved?.id)) {
        return
      }
      if (saved) {
        if (draft.mode === 'new' || draft.editSession || selectedPresetId === saved.id) {
          onSelectPreset(saved)
        }
        finishDraft()
        setOpen(false)
      } else if (mountedRef.current) {
        setOperationError(
          translate('sparsePreset.saveFailed', 'Could not save the preset. Try again.')
        )
      }
    } catch {
      if (mountedRef.current) {
        setOperationError(
          translate('sparsePreset.saveFailed', 'Could not save the preset. Try again.')
        )
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }, [
    canSave,
    draft,
    finishDraft,
    hostId,
    mountedRef,
    ownsSparseSave,
    onSelectPreset,
    parsedDirectories,
    repoId,
    saveSparsePreset,
    selectedPresetId,
    trimmedName
  ])

  const handleSelectOff = useCallback((): void => {
    if (disabled || !presetsLoaded) {
      return
    }
    onSelectPreset(null)
    setDraft(null)
    setOpen(false)
  }, [disabled, onSelectPreset, presetsLoaded, setDraft])

  const handleSelectPreset = useCallback(
    (preset: SparsePreset): void => {
      if (disabled || !presetsLoaded) {
        return
      }
      onSelectPreset(preset)
      setDraft(null)
      setOpen(false)
    },
    [disabled, onSelectPreset, presetsLoaded, setDraft]
  )

  const loadState: PresetLoadState = disabled
    ? 'disabled'
    : isLoadingPresets
      ? 'loading'
      : hasPresetLoadError
        ? 'failed'
        : presetsLoaded
          ? 'loaded'
          : 'not-loaded'
  const triggerLabel = presetTriggerLabel(loadState, selectedPresetName, t)

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(nextOpen) => {
          if (nextOpen && draft) {
            setEditorOpen(true)
            return
          }
          if (nextOpen && presetsLoading) {
            setOpen(false)
            return
          }
          setOpen(nextOpen)
        }}
      >
        <PopoverTrigger asChild aria-haspopup="listbox">
          <button
            ref={triggerRef}
            type="button"
            aria-haspopup="listbox"
            aria-labelledby={disabled ? labelId : `${labelId} ${valueId}`}
            aria-describedby={disabled ? valueId : undefined}
            aria-expanded={open}
            aria-busy={isLoadingPresets}
            disabled={disabled || isLoadingPresets}
            className={`-ml-2 flex h-7 w-[calc(100%+0.5rem)] min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-md border border-transparent bg-transparent px-2 text-left text-[12.5px] font-normal outline-none transition-colors hover:bg-foreground/[0.04] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 disabled:pointer-events-none disabled:opacity-70 ${!selectedPresetName || disabled ? 'text-muted-foreground' : 'text-foreground'}`}
          >
            <span id={valueId} className="truncate">
              {triggerLabel}
            </span>
            <PresetTriggerIcon loadState={loadState} />
          </button>
        </PopoverTrigger>
        <PopoverContent
          ref={contentRef}
          align="end"
          sideOffset={4}
          collisionPadding={24}
          wheelScroll
          className="w-[min(17rem,calc(100vw-3rem))] max-w-[calc(100vw-3rem)]"
          onOpenAutoFocus={(event) => {
            const content = event.currentTarget
            if (!(content instanceof HTMLElement)) {
              return
            }
            const searchInput = content.querySelector<HTMLInputElement>(
              '[data-slot="command-input"]'
            )
            if (searchInput) {
              event.preventDefault()
              searchInput.focus()
            }
          }}
          onCloseAutoFocus={(event) => {
            if (draft) {
              event.preventDefault()
            }
          }}
        >
          {!presetsLoaded ? (
            <PresetLoadPanel
              error={hasPresetLoadError ? presetsLoadError : null}
              label={triggerLabel}
              onLoad={handleRetryLoadPresets}
            />
          ) : (
            <SparsePresetChooser
              presets={visiblePresets}
              selectedPresetId={selectedPresetId}
              onSelect={handleSelectPreset}
              onSelectFull={handleSelectOff}
              onEdit={startEditPreset}
              onNew={startNewPreset}
            />
          )}
        </PopoverContent>
      </Popover>
      {draft && editorOpen ? (
        <SparsePresetInlineEditor
          draft={draft}
          parsedDirectories={parsedDirectories}
          nameError={nameError}
          submitting={submitting}
          canSave={!disabled && !submitting && presetsLoaded}
          setNameInputNode={setNameInputNode}
          onDraftChange={setDraft}
          onCancel={finishDraft}
          onDismiss={dismissEditor}
          onSave={() => void handleSaveDraft()}
          operationError={operationError}
          repoRootPath={repo?.path}
          repoHostId={hostId}
          repoConnectionId={repo?.connectionId ?? undefined}
        />
      ) : null}
    </>
  )
}
