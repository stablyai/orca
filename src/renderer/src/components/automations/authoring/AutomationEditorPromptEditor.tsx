import React, { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import Editor, { type OnMount } from '@monaco-editor/react'
import type { editor } from 'monaco-editor'
import { installMonacoEditorFindShortcut } from '@/components/editor/commands/editor-shortcuts'
import { installMonacoAppMenuEditActions } from '@/components/editor/commands/editor-app-menu-edit-actions'
import {
  syncContentOnMount,
  syncContentUpdate
} from '@/components/editor/model-lifetime/buffer-text/monaco-content-sync'
import { getModelText } from '@/components/editor/model-lifetime/buffer-text/monaco-model-file-text'
import { isMonacoFindWidgetOpen } from '@/components/editor/monaco/monaco-find-widget'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { monacoTypographyOptions } from '@/lib/editor/appearance/editor-typography'
import { useEditorTypography } from '@/lib/editor/appearance/use-editor-typography'
import '@/lib/editor/monaco/monaco-setup'
import { cn } from '@/lib/class-names'
import { buildAutomationPromptEditorOptions } from './automation-editor-prompt-options'
import { useMonacoTheme } from '@/lib/editor/appearance/use-monaco-theme'

export const AUTOMATION_PROMPT_EDITOR_SLOT = 'automation-prompt-editor'

export function getAutomationPromptEditorRoot(
  dialog: EventTarget | null | undefined
): Element | null {
  return dialog instanceof Element
    ? dialog.querySelector(`[data-slot="${AUTOMATION_PROMPT_EDITOR_SLOT}"]`)
    : null
}

function installPromptEditorEscapeDismiss(
  target: HTMLElement,
  onDismissRef: { current?: () => void }
): () => void {
  const handleEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.repeat || isImeOwnedKeyboardEvent(event)) {
      return
    }
    if (isMonacoFindWidgetOpen(target)) {
      return
    }
    // Monaco consumes Escape even with find closed; preserve the surrounding dialog’s dismiss path.
    if (!onDismissRef.current) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    onDismissRef.current()
  }
  target.addEventListener('keydown', handleEscape, true)
  return () => target.removeEventListener('keydown', handleEscape, true)
}

type AutomationEditorPromptEditorProps = Pick<
  React.AriaAttributes,
  'aria-invalid' | 'aria-describedby'
> & {
  promptRef?: React.Ref<{ focus: () => void }>
  value: string
  placeholder: string
  ariaLabel: string
  onChange: (value: string) => void
  onDismiss?: () => void
}

export function AutomationEditorPromptEditor({
  promptRef,
  value,
  placeholder,
  ariaLabel,
  onChange,
  onDismiss,
  ...validation
}: AutomationEditorPromptEditorProps): React.JSX.Element {
  const typography = useEditorTypography()
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null)
  React.useImperativeHandle(promptRef, () => ({ focus: () => editorRef.current?.focus() }), [])
  const contentRef = useRef(value)
  const lastSyncedContentRef = useRef(value)
  const isApplyingProgrammaticContentRef = useRef(false)
  const onDismissRef = useRef(onDismiss)

  useLayoutEffect(() => {
    onDismissRef.current = onDismiss
  }, [onDismiss])

  const monacoTheme = useMonacoTheme()
  const options = useMemo(
    () =>
      buildAutomationPromptEditorOptions({
        ariaLabel,
        typography: monacoTypographyOptions(typography),
        placeholder
      }),
    [ariaLabel, typography, placeholder]
  )

  const handleChange = useCallback(
    (nextValue: string | undefined) => {
      if (isApplyingProgrammaticContentRef.current) {
        return
      }
      // The wrapper emits getValue(), which drops a leading BOM that the syncs compare against.
      const model = editorRef.current?.getModel()
      const next = model ? getModelText(model) : (nextValue ?? '')
      lastSyncedContentRef.current = next
      onChange(next)
    },
    [onChange]
  )

  const handleMount = useCallback<OnMount>((editorInstance) => {
    editorRef.current = editorInstance
    const editorDomNode = editorInstance.getContainerDomNode()
    const cleanupFindShortcut = installMonacoEditorFindShortcut(editorInstance)
    const cleanupAppMenuEditActions = installMonacoAppMenuEditActions(editorInstance)
    const cleanupEscapeDismiss = installPromptEditorEscapeDismiss(editorDomNode, onDismissRef)
    isApplyingProgrammaticContentRef.current = true
    try {
      if (syncContentOnMount(editorInstance, contentRef.current)) {
        lastSyncedContentRef.current = contentRef.current
      }
    } finally {
      isApplyingProgrammaticContentRef.current = false
    }
    editorInstance.onDidDispose(() => {
      cleanupFindShortcut()
      cleanupAppMenuEditActions()
      cleanupEscapeDismiss()
      if (editorRef.current === editorInstance) {
        editorRef.current = null
      }
    })
  }, [])

  // Apply template changes as undoable model edits; setValue would discard Cmd+Z history.
  useLayoutEffect(() => {
    contentRef.current = value
    const mountedEditor = editorRef.current
    if (!mountedEditor || lastSyncedContentRef.current === value) {
      return
    }
    isApplyingProgrammaticContentRef.current = true
    try {
      syncContentUpdate(mountedEditor, value)
      lastSyncedContentRef.current = value
    } finally {
      isApplyingProgrammaticContentRef.current = false
    }
  }, [value])

  return (
    <div
      {...validation}
      data-slot={AUTOMATION_PROMPT_EDITOR_SLOT}
      className={cn(
        'code-editor-colors relative min-h-0 w-full flex-1 overflow-hidden rounded-lg border border-border/70 bg-editor-surface @max-[35rem]:min-h-[max(12rem,40vh)]',
        'focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20',
        // Tint Monaco’s placeholder token as ghost text rather than typed content.
        '[--vscode-editor-placeholder-foreground:color-mix(in_srgb,var(--muted-foreground)_50%,transparent)]'
      )}
    >
      <div className="absolute inset-0">
        <Editor
          height="100%"
          defaultLanguage="plaintext"
          // Own post-mount syncing; a controlled value would wipe Monaco’s undo stack.
          defaultValue={value}
          theme={monacoTheme}
          onChange={handleChange}
          onMount={handleMount}
          options={options}
          loading={<div className="h-full w-full bg-editor-surface" aria-hidden="true" />}
        />
      </div>
    </div>
  )
}
