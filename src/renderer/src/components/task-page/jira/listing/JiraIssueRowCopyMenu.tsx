import { useRef, useState, type ReactNode } from 'react'
import { Clipboard, FileText } from 'lucide-react'
import { toast } from 'sonner'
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
import { jiraGetIssueForTarget } from '@/runtime/jira/runtime-jira-detail-client'
import type { JiraIssue } from '../../../../../../shared/jira/jira-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { copyJiraTextToClipboard } from '../issue-workspace/jira-issue-workspace-actions'
import {
  issueCopyFailedMessage,
  type IssueCopyTarget
} from '../../../clipboard/issue-copy-target-messages'
import { buildJiraIssuePrompt } from '../creation/jira-prompt-templates'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import { JiraPromptTemplatePopover } from '../creation/JiraPromptTemplatePopover'

type PromptTemplate = { issue: JiraIssue; loading: boolean }

export function JiraIssueRowCopyMenu({
  issue,
  target,
  otherPrompt,
  onOtherPromptChange,
  children
}: {
  issue: JiraIssue
  target: RuntimeClientTarget | null
  otherPrompt: string
  onOtherPromptChange: (otherPrompt: string) => void
  children?: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [template, setTemplate] = useState<PromptTemplate | null>(null)
  const templateRef = useRef<PromptTemplate | null>(null)
  const showTemplate = (next: PromptTemplate | null) => {
    templateRef.current = next
    setTemplate(next)
  }
  const templateOpen = template !== null
  const anchorRef = useRef<HTMLElement | null>(null)
  const setAnchor = (element: HTMLDivElement | null) => {
    anchorRef.current = element
  }

  // Lists leave the description out, so a prompt reads the whole issue first.
  async function loadPromptIssue(): Promise<JiraIssue> {
    if (issue.description?.trim()) {
      return issue
    }
    const loaded = target ? await jiraGetIssueForTarget(target, issue.key, issue.siteId) : null
    if (!loaded) {
      throw new Error('Jira issue unavailable')
    }
    return loaded
  }

  function openTemplate(): void {
    const opened = { issue, loading: true }
    const isOpen = (): boolean => templateRef.current === opened
    showTemplate(opened)
    loadPromptIssue().then(
      (loaded) => isOpen() && showTemplate({ issue: loaded, loading: false }),
      // Copy stays disabled: the preview has no description.
      () => isOpen() && toast.error(issueCopyFailedMessage('prompt'))
    )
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
      <Item
        onSelect={() =>
          void copyJiraTextToClipboard(loadPromptIssue().then(buildJiraIssuePrompt), 'prompt')
        }
      >
        <Clipboard className="size-3.5" />
        {t('auto.components.JiraIssueWorkspace.0cc62bd690', 'Copy prompt')}
      </Item>
      <Separator />
      <Item onSelect={openTemplate}>
        <FileText className="size-3.5" />
        {t('jira.prompt.dialogTitle', 'Copy prompt from template')}
      </Item>
    </>
  )
  return (
    <Popover open={templateOpen} onOpenChange={(open) => !open && showTemplate(null)}>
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
      {template ? (
        <JiraPromptTemplatePopover
          issue={template.issue}
          loading={template.loading}
          otherPrompt={otherPrompt}
          onOtherPromptChange={onOtherPromptChange}
          onClose={() => {
            showTemplate(null)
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
