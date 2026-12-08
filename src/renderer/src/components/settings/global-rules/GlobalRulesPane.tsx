import React, { useCallback, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, ExternalLink, Loader2, RefreshCw, Save } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { GlobalRulesTargetState } from '../../../../../shared/global-rules/global-rules-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { GlobalRulesConflictDialog } from './GlobalRulesConflictDialog'
import { GlobalRulesReloadDialog } from './GlobalRulesReloadDialog'
import { GlobalRulesTargetRow } from './GlobalRulesTargetRow'
import { useGlobalRulesController } from './use-global-rules-controller'

export function GlobalRulesPane({
  target,
  onDirtyChange,
  discardSignal
}: {
  target: RuntimeClientTarget
  onDirtyChange?: (dirty: boolean) => void
  discardSignal?: number
}): React.JSX.Element | null {
  const t = useTranslate()
  const [showOtherAgents, setShowOtherAgents] = useState(false)
  const [confirmReloadOpen, setConfirmReloadOpen] = useState(false)
  const reloadButtonRef = useRef<HTMLButtonElement | null>(null)
  const reloadTriggerRef = useRef<HTMLElement | null>(null)
  const {
    state,
    draft,
    setDraft,
    loading,
    saving,
    busyTargetId,
    loadError,
    conflictTarget,
    setConflictTarget,
    isDirty,
    primaryTargets,
    otherTargets,
    linkableDetected,
    load,
    handleSave,
    runLink,
    runUnlink,
    handleLinkAllDetected
  } = useGlobalRulesController(target, { onDirtyChange, discardSignal })

  const requestReload = useCallback(
    (event?: React.MouseEvent<HTMLElement>) => {
      if (isDirty) {
        reloadTriggerRef.current = event?.currentTarget ?? reloadButtonRef.current
        setConfirmReloadOpen(true)
        return
      }
      void load()
    },
    [isDirty, load]
  )

  const handleEditorKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      const isMac = navigator.userAgent.includes('Mac')
      const modifier = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
        event.preventDefault()
        if (isDirty && !saving && !loading && busyTargetId === null) {
          void handleSave()
        }
      }
    },
    [busyTargetId, handleSave, isDirty, loading, saving]
  )

  if (loading && !state) {
    return (
      <div className="flex items-center gap-2 px-1 text-sm text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin" />
        <span>{t('settings.globalRules.loading', 'Reading global rules…')}</span>
      </div>
    )
  }

  if (loadError && !state) {
    return (
      <div className="space-y-3 px-1" role="status">
        <p className="text-sm text-destructive">{loadError}</p>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          <RefreshCw />
          {t('settings.globalRules.retry', 'Retry')}
        </Button>
      </div>
    )
  }

  if (!state) {
    return null
  }

  const canOpenFileLocally = target.kind === 'local' && state.exists

  const isMutating = loading || saving || busyTargetId !== null

  const renderRow = (row: GlobalRulesTargetState): React.JSX.Element => (
    <GlobalRulesTargetRow
      key={row.id}
      row={row}
      disabled={isMutating}
      busy={busyTargetId === row.id || busyTargetId === 'all'}
      onLink={(entry) => void runLink(entry, 'refuse')}
      onUnlink={(entry) => void runUnlink(entry)}
      onResolveConflict={setConflictTarget}
    />
  )

  return (
    <div className="space-y-8">
      <SettingsGroup
        title={t('settings.globalRules.sourceTitle', 'Shared rules file')}
        description={
          <span>
            {t(
              'settings.globalRules.sourceDescription',
              'Edit one canonical file and share it across all linked agents.'
            )}{' '}
            <code className="font-mono text-foreground">{state.canonicalDisplayPath}</code>
          </span>
        }
        action={
          <div className="flex items-center gap-1.5">
            {canOpenFileLocally ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={t('settings.globalRules.openFile', 'Open file')}
                    onClick={() =>
                      void window.api.shell.openFilePath(
                        state.canonicalPath,
                        getRuntimeTargetHostId(target)
                      )
                    }
                  >
                    <ExternalLink className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {t('settings.globalRules.openFile', 'Open file')}
                </TooltipContent>
              </Tooltip>
            ) : null}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  ref={reloadButtonRef}
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  disabled={isMutating}
                  aria-label={t('settings.globalRules.reload', 'Reload from disk')}
                  onClick={requestReload}
                >
                  <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t('settings.globalRules.reload', 'Reload from disk')}
              </TooltipContent>
            </Tooltip>
            <Button
              size="sm"
              disabled={isMutating || (!isDirty && state.exists)}
              onClick={() => void handleSave()}
            >
              {saving ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Save className="size-3.5" />
              )}
              {saving
                ? t('settings.globalRules.saving', 'Saving…')
                : state.exists
                  ? t('settings.globalRules.save', 'Save')
                  : t('settings.globalRules.create', 'Create file')}
            </Button>
          </div>
        }
      >
        <div className="space-y-2.5 py-4">
          {loadError ? (
            <div
              className="flex items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              role="alert"
            >
              <span>{loadError}</span>
              <Button variant="outline" size="sm" disabled={isMutating} onClick={requestReload}>
                <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
                {t('settings.globalRules.retry', 'Retry')}
              </Button>
            </div>
          ) : null}
          <Textarea
            variant="code"
            value={draft}
            disabled={isMutating}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleEditorKeyDown}
            placeholder={t(
              'settings.globalRules.placeholder',
              '# Global agent rules\n\nWrite rules here that every linked agent should follow across projects…'
            )}
            aria-label={t('settings.globalRules.editorLabel', 'Global rules content')}
            className="min-h-[220px] resize-y"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
            <span>
              {isDirty
                ? t('settings.globalRules.unsavedChanges', 'Unsaved changes')
                : state.exists
                  ? t('settings.globalRules.fileReady', 'Saved at {{path}}', {
                      path: state.canonicalDisplayPath
                    })
                  : t(
                      'settings.globalRules.fileNotCreated',
                      'File will be created at {{path}} when saved or when you link an agent.',
                      { path: state.canonicalDisplayPath }
                    )}
            </span>
            <ShortcutKeyCombo
              size="compact"
              keys={[navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl', 'S']}
            />
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup
        title={t('settings.globalRules.agentsTitle', 'Synced agents')}
        description={t(
          'settings.globalRules.agentsDescription',
          'Each enabled agent links its global rules file to {{path}}. Existing files are never overwritten without your confirmation.',
          { path: state.canonicalDisplayPath }
        )}
        action={
          linkableDetected.length > 0 ? (
            <Button
              variant="outline"
              size="sm"
              disabled={isMutating}
              onClick={() => void handleLinkAllDetected()}
            >
              {busyTargetId === 'all' ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('settings.globalRules.syncAllDetected', 'Sync all detected')}
            </Button>
          ) : null
        }
      >
        {primaryTargets.length > 0 ? (
          primaryTargets.map(renderRow)
        ) : (
          <div className="py-4 text-xs text-muted-foreground">
            {t(
              'settings.globalRules.noDetectedAgents',
              'No supported agents were detected on this host yet. Expand other supported agents below to link one manually.'
            )}
          </div>
        )}
      </SettingsGroup>

      {otherTargets.length > 0 ? (
        <div className="space-y-3">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 px-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            aria-expanded={showOtherAgents}
            onClick={() => setShowOtherAgents((open) => !open)}
          >
            {showOtherAgents ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
            <span>
              {t('settings.globalRules.otherAgents', 'Other supported agents ({{count}})', {
                count: otherTargets.length
              })}
            </span>
          </button>
          {showOtherAgents ? <SettingsGroup>{otherTargets.map(renderRow)}</SettingsGroup> : null}
        </div>
      ) : null}

      <p className="px-1 text-xs text-muted-foreground">
        {t(
          'settings.globalRules.managedHomesNote',
          'Applies in native chats, Orca terminals, and outside Orca. Managed accounts (Claude profiles, Codex homes, Antigravity chats, OpenCode) inherit these files automatically.'
        )}
      </p>

      <GlobalRulesConflictDialog
        target={conflictTarget}
        canonicalDisplayPath={state.canonicalDisplayPath}
        backupDisplayPath={state.backupDisplayPath}
        busy={busyTargetId !== null || saving}
        onClose={() => setConflictTarget(null)}
        onResolve={(resolution) => {
          if (conflictTarget) {
            void runLink(conflictTarget, resolution)
          }
        }}
      />
      <GlobalRulesReloadDialog
        open={confirmReloadOpen}
        canonicalDisplayPath={state.canonicalDisplayPath}
        busy={isMutating}
        returnFocusRef={reloadTriggerRef}
        onClose={() => setConfirmReloadOpen(false)}
        onConfirm={() => {
          setConfirmReloadOpen(false)
          void load()
        }}
      />
    </div>
  )
}
