import React from 'react'
import { HoverCardContent } from '@/components/ui/hover-card'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import { SelectedTextCopyMenu } from '@/components/clipboard/SelectedTextCopyMenu'
import { WORKTREE_NATIVE_CONTEXT_MENU_ATTR } from '../../workspace-actions/context-menu/worktree-context-menu-policy'
import { HoverCardBody, type HoverCardBodyProps } from '../hover/HoverCardBody'
import { useWorkspaceReferenceLinkActions } from '../review/use-workspace-reference-link-actions'

export function WorktreeCardHoverContent(props: HoverCardBodyProps): React.JSX.Element {
  const { linkActionPopoverProps, onOpenLink, onAuxClickCapture } =
    useWorkspaceReferenceLinkActions(props.workspace?.id, props.detailsHoverControl)

  return (
    <>
      <span className="contents" onClick={(event) => event.stopPropagation()}>
        <LinkActionPopover {...linkActionPopoverProps} />
      </span>
      <HoverCardContent
        side="right"
        align="start"
        sideOffset={8}
        variant="workspace-details"
        className="group/card w-80"
        {...{ [WORKTREE_NATIVE_CONTEXT_MENU_ATTR]: '' }}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onAuxClickCapture={onAuxClickCapture}
        onWheel={(event) => event.stopPropagation()}
      >
        <SelectedTextCopyMenu>
          <HoverCardBody {...props} onOpenLink={onOpenLink} />
        </SelectedTextCopyMenu>
      </HoverCardContent>
    </>
  )
}
