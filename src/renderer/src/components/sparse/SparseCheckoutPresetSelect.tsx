import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronsUpDown, LoaderCircle, RefreshCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SparsePresetChooser } from './SparsePresetChooser'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  focusSparseNameIfOwned,
  focusSparseSearchIfOwned,
  parseSparsePresetDirectories,
  resolveSparsePresetDraftState,
  validateSparsePresetName,
  type SparsePresetDraftState
} from '@/components/sparse/sparse-preset-draft'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { SparsePreset } from '../../../../shared/worktree/create-types'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { SparsePresetDraft } from './SparseCheckoutPresetDraftForm'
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
  disabledReason?: string
  onEditingChange?: (editing: boolean) => void
  /** Held by the form, so an unsaved draft outlives the popover this is in. */
  ownsSparseSave?: (draft: SparsePresetDraft, selected: string | null, savedId?: string) => boolean
  draft: SparsePresetDraft | null
  onDraftChange: (draft: SparsePresetDraft | null) => void
  onDraftStateChange?: (state: SparsePresetDraftState) => void
  compact?: boolean
  labelId?: string
}

export default function SparseCheckoutPresetSelect({
  repoId,
  hostId,
  presets,
  selectedPresetId,
  selectedPresetName: pickedName = null,
  onSelectPreset,
  disabled = false,
  disabledReason,
  onEditingChange,
  draft,
  ownsSparseSave,
  onDraftChange: setDraft,
  onDraftStateChange,
  compact = false,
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
  const nameInputRef = useRef<HTMLInputElement>(null)
  const nameInputFocusFrameRef = useRef<number | null>(null)
  const mountedRef = useMountedRef()
  const valueId = `${useId()}value`

  const visiblePresets = presetsForRepo ?? presets
  const presetsLoaded = presetsForRepo !== undefined
  const isLoadingPresets = !disabled && presetsLoading
  const hasPresetLoadError = !disabled && !presetsLoaded && !!presetsLoadError
  const draftState = resolveSparsePresetDraftState(draft, visiblePresets, submitting)

  useEffect(() => {
    onDraftStateChange?.(draftState)
    onEditingChange?.(draftState === 'unsaved')
  }, [draftState, onDraftStateChange, onEditingChange])
  const dropUnchangedDraft = useLatestHandler(() => {
    if (draftState !== 'unsaved') {
      setDraft(null)
      onDraftStateChange?.('idle')
    }
    onEditingChange?.(false)
  })
  useEffect(() => dropUnchangedDraft, [dropUnchangedDraft])

  const finishDraft = useCallback(() => {
    setDraft(null)
    setEditorOpen(false)
    onDraftStateChange?.('idle')
    onEditingChange?.(false)
    triggerRef.current?.focus()
  }, [onDraftStateChange, onEditingChange, setDraft])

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

  const cancelNameInputFocusFrame = useCallback((): void => {
    if (nameInputFocusFrameRef.current === null) {
      return
    }
    cancelAnimationFrame(nameInputFocusFrameRef.current)
    nameInputFocusFrameRef.current = null
  }, [])

  const setNameInputNode = useCallback(
    (node: HTMLInputElement | null): void => {
      // Why: the queued draft focus is only valid while this input is mounted.
      if (!node) {
        cancelNameInputFocusFrame()
      }
      nameInputRef.current = node
    },
    [cancelNameInputFocusFrame]
  )

  const startDraft = useCallback(
    (nextDraft: SparsePresetDraft): void => {
      if (disabled || !presetsLoaded) {
        return
      }
      setOpen(false)
      setOperationError(null)
      setDraft(nextDraft)
      setEditorOpen(true)
      cancelNameInputFocusFrame()
      nameInputFocusFrameRef.current = requestAnimationFrame(() => {
        nameInputFocusFrameRef.current = null
        focusSparseNameIfOwned(nameInputRef.current, triggerRef.current)
      })
    },
    [cancelNameInputFocusFrame, disabled, presetsLoaded, setDraft]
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

  const triggerLabel =
    compact && disabled
      ? (disabledReason ?? t('auto.components.NewWorkspaceComposerCard.localOnly', 'Local only'))
      : isLoadingPresets
        ? t('sparsePreset.loading', 'Loading presets...')
        : hasPresetLoadError
          ? t(
              'auto.components.sparse.SparseCheckoutPresetSelect.a683a4bc8e',
              'Retry loading presets'
            )
          : !presetsLoaded
            ? t('auto.components.sparse.SparseCheckoutPresetSelect.16223dde6a', 'Load presets')
            : selectedPresetName
              ? selectedPresetName
              : compact
                ? t('sparsePreset.fullShort', 'Full')
                : t('sparsePreset.fullCheckout', 'Full checkout')

  const triggerIcon = isLoadingPresets ? (
    <LoaderCircle className="size-3.5 shrink-0 animate-spin opacity-60" />
  ) : hasPresetLoadError || !presetsLoaded ? (
    <RefreshCcw className="size-3.5 shrink-0 opacity-60" />
  ) : (
    <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" />
  )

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
          {compact ? (
            <button
              ref={triggerRef}
              type="button"
              aria-haspopup="listbox"
              aria-labelledby={disabled ? labelId : labelId ? `${labelId} ${valueId}` : valueId}
              aria-describedby={disabled ? valueId : undefined}
              aria-expanded={open}
              aria-busy={isLoadingPresets}
              disabled={disabled || isLoadingPresets}
              className={`-ml-2 flex h-7 w-[calc(100%+0.5rem)] min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-md border border-transparent bg-transparent px-2 text-left text-[12.5px] font-normal outline-none transition-colors hover:bg-foreground/[0.04] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 disabled:pointer-events-none disabled:opacity-70 ${!selectedPresetName || disabled ? 'text-muted-foreground' : 'text-foreground'}`}
            >
              <span id={valueId} className="truncate">
                {triggerLabel}
              </span>
              {disabled ? null : triggerIcon}
            </button>
          ) : (
            <Button
              ref={triggerRef}
              type="button"
              variant="outline"
              role="combobox"
              aria-haspopup="listbox"
              aria-label={t('sparsePreset.checkoutPreset', 'Checkout preset')}
              aria-expanded={open}
              aria-busy={isLoadingPresets}
              aria-disabled={Boolean(draft) || undefined}
              disabled={disabled || isLoadingPresets}
              className="w-full justify-between"
            >
              <span className="truncate">{triggerLabel}</span>
              {triggerIcon}
            </Button>
          )}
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
            <div className="p-1">
              {hasPresetLoadError ? (
                <div className="px-2 py-1.5 text-[11px] text-destructive">
                  <span className="break-words">{presetsLoadError}</span>
                </div>
              ) : null}
              <button
                type="button"
                className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-accent hover:text-accent-foreground"
                onClick={handleRetryLoadPresets}
              >
                <RefreshCcw className="size-3.5 text-muted-foreground" />
                <span className="truncate">{triggerLabel}</span>
              </button>
            </div>
          ) : (
            <SparsePresetChooser
              presets={visiblePresets}
              selectedPresetId={selectedPresetId}
              onSelect={handleSelectPreset}
              onSelectFull={handleSelectOff}
              onEdit={startEditPreset}
              onNew={startNewPreset}
              compact={compact}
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
