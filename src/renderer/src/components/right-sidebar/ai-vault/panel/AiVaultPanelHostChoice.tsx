import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ComponentType,
  type ReactNode,
  type Ref
} from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { AiVaultPanelHandle, AiVaultPanelProps } from '../scope/ai-vault-panel-handle'
import {
  useAiVaultPanelContext,
  type AiVaultPanelReadyContext
} from '../scope/use-ai-vault-panel-context'
import { VaultHostScopeMenu } from './AiVaultPanelControls'

export type AiVaultPanelContentsProps = AiVaultPanelProps & { context: AiVaultPanelReadyContext }

export function AiVaultPanelHostGate({
  PanelContents,
  ...props
}: AiVaultPanelProps & {
  PanelContents: ComponentType<AiVaultPanelContentsProps>
}): React.JSX.Element {
  const context = useAiVaultPanelContext(props.workspace, props.confirmAllHosts)
  const panelRef = useRef<AiVaultPanelHandle>(null)
  const wasChoosing = useRef(context.needsHostChoice)
  useImperativeHandle(
    props.ref,
    () => ({
      focusSearch: (scope) => panelRef.current?.focusSearch(scope),
      clearSearch: () => panelRef.current?.clearSearch() ?? false
    }),
    []
  )
  useLayoutEffect(() => {
    if (wasChoosing.current && !context.needsHostChoice) {
      panelRef.current?.focusSearch()
    }
    wasChoosing.current = context.needsHostChoice
  }, [context.needsHostChoice])
  if (context.needsHostChoice) {
    return (
      <AiVaultPanelHostChoice ref={panelRef} context={context} headerAction={props.headerAction} />
    )
  }
  return <PanelContents {...props} ref={panelRef} context={context} />
}

function AiVaultPanelHostChoice({
  ref,
  context,
  headerAction
}: {
  ref?: Ref<AiVaultPanelHandle>
  context: Extract<ReturnType<typeof useAiVaultPanelContext>, { needsHostChoice: true }>
  headerAction?: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const triggerRef = useRef<HTMLButtonElement>(null)
  useImperativeHandle(
    ref,
    () => ({ focusSearch: () => triggerRef.current?.focus(), clearSearch: () => false }),
    []
  )
  return (
    <div className="flex h-full flex-col bg-sidebar">
      <div className="flex items-center gap-1.5 border-b border-sidebar-border px-2.5 py-2">
        <div className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
          {t('auto.components.right.sidebar.AiVaultPanel.sessionHistory', 'Agent Session History')}
        </div>
        <VaultHostScopeMenu
          executionHostScope={null}
          hostOptions={context.hostOptions}
          onExecutionHostScopeChange={context.onExecutionHostScopeChange}
          triggerRef={triggerRef}
        />
        {headerAction}
      </div>
      <p role="status" className="px-3 py-3 text-xs text-muted-foreground">
        {t(
          'sessionSearch.panel.chooseHostBeforeSearch',
          'Choose a host to search Session History.'
        )}
      </p>
    </div>
  )
}
