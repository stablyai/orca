import { useRef, useState, type ReactNode } from 'react'
import { Clipboard, FileText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { JiraIssue } from '../../../../../../shared/jira/jira-types'
import { copyJiraTextToClipboard } from '../issue-workspace/jira-issue-workspace-actions'
import type { IssueCopyTarget } from '../../../clipboard/issue-copy-target-messages'
import { buildJiraIssuePrompt } from '../creation/jira-prompt-templates'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import { JiraPromptTemplatePopover } from '../creation/JiraPromptTemplatePopover'

export function JiraIssueRowCopyMenu({
  issue,
  otherPrompt,
  onOtherPromptChange,
  children
}: {
  issue: JiraIssue
  otherPrompt: string
  onOtherPromptChange: (otherPrompt: string) => void
  children?: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [templateOpen, setTemplateOpen] = useState(false)
  const anchorRef = useRef<HTMLElement | null>(null)
  const setAnchor = (element: HTMLDivElement | null) => {
    anchorRef.current = element
  }
  const actions: { label: string; text: string; copyTarget: IssueCopyTarget }[] = [
    {
      label: t('auto.components.JiraIssueWorkspace.38839801e8', 'Copy key'),
      text: issue.key,
      copyTarget: 'key'
    },
    {
      label: t('auto.components.JiraIssueWorkspace.779bb91ee0', 'Copy URL'),
      text: issue.url,
      copyTarget: 'url'
    },
    {
      label: t('auto.components.JiraIssueWorkspace.0cc62bd690', 'Copy prompt'),
      text: buildJiraIssuePrompt(issue),
      copyTarget: 'prompt'
    }
  ]
  const Item = children ? ContextMenuItem : DropdownMenuItem
  const Separator = children ? ContextMenuSeparator : DropdownMenuSeparator
  const items = (
    <>
      {actions.map((action) => (
        <Item
          key={action.copyTarget}
          onSelect={() => void copyJiraTextToClipboard(action.text, action.copyTarget)}
        >
          <Clipboard className="size-3.5" />
          {action.label}
        </Item>
      ))}
      <Separator />
      <Item onSelect={() => setTemplateOpen(true)}>
        <FileText className="size-3.5" />
        {t('jira.prompt.dialogTitle', 'Copy prompt from template')}
      </Item>
    </>
  )
  return (
    <Popover open={templateOpen} onOpenChange={setTemplateOpen}>
      {children ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <PopoverAnchor asChild ref={setAnchor}>
              {children}
            </PopoverAnchor>
          </ContextMenuTrigger>
          <ContextMenuContent
            onClick={(event) => event.stopPropagation()}
            onCloseAutoFocus={(event) => {
              if (templateOpen) {
                event.preventDefault()
              }
            }}
          >
            {items}
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <PopoverAnchor asChild ref={setAnchor}>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('jira.copy.context', 'Copy context for {{key}}', {
                      key: issue.key
                    })}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <Clipboard className="size-3.5" />
                  </Button>
                </PopoverAnchor>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{t('jira.copy.actions', 'Copy issue context')}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent
            align="end"
            onClick={(event) => event.stopPropagation()}
            onCloseAutoFocus={(event) => {
              if (templateOpen) {
                event.preventDefault()
              }
            }}
          >
            {items}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {templateOpen ? (
        <JiraPromptTemplatePopover
          issue={issue}
          otherPrompt={otherPrompt}
          onOtherPromptChange={onOtherPromptChange}
          onClose={() => {
            setTemplateOpen(false)
            onOtherPromptChange('')
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            anchorRef.current?.focus()
          }}
        />
      ) : null}
    </Popover>
  )
}
