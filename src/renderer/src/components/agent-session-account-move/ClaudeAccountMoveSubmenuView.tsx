import { Check, RotateCw, UserRound } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'

export type ClaudeAccountMoveMenuKind = 'context' | 'dropdown'

export type ClaudeAccountMoveChoice = {
  /** Null is System default. */
  id: string | null
  label: string
  needsSignIn: boolean
  /** In another organization than the conversation's, so Claude cannot resume it there. */
  otherOrganization: boolean
  /** The account the terminal runs on now. */
  current: boolean
}

const MENU_PARTS = {
  context: {
    Sub: ContextMenuSub,
    SubTrigger: ContextMenuSubTrigger,
    SubContent: ContextMenuSubContent,
    Item: ContextMenuItem,
    Label: ContextMenuLabel,
    Separator: ContextMenuSeparator
  },
  dropdown: {
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent,
    Item: DropdownMenuItem,
    Label: DropdownMenuLabel,
    Separator: DropdownMenuSeparator
  }
} as const

/** The "Claude account ▸" submenu as shown: the trigger names the current account, and the
 *  choices are 'loading' or 'failed' until the account list arrives, or 'no-session' while the
 *  terminal runs no conversation Orca knows, since a move binds to one. */
export function ClaudeAccountMoveSubmenuView({
  menuKind,
  separator,
  disabled,
  currentLabel,
  choices,
  onPick,
  onRetry
}: {
  menuKind: ClaudeAccountMoveMenuKind
  /** A separator before or after the submenu, shown only with it. */
  separator?: 'before' | 'after'
  disabled: boolean
  currentLabel: string | null
  choices: readonly ClaudeAccountMoveChoice[] | 'loading' | 'failed' | 'no-session'
  onPick: (choice: ClaudeAccountMoveChoice) => void
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { Sub, SubTrigger, SubContent, Item, Label, Separator } = MENU_PARTS[menuKind]
  return (
    <>
      {separator === 'before' ? <Separator /> : null}
      <Sub>
        <SubTrigger disabled={disabled}>
          <UserRound className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {t('components.agentSessionAccountMove.trigger', 'Claude account')}
          </span>
          {currentLabel ? (
            <span className="ml-3 max-w-40 truncate text-xs text-muted-foreground">
              {currentLabel}
            </span>
          ) : null}
        </SubTrigger>
        <SubContent scrollable className="max-w-80 min-w-56">
          <Label>
            {t(
              'components.agentSessionAccountMove.hint',
              'Restarts this terminal and resumes its conversation on the chosen account.'
            )}
          </Label>
          <Separator />
          {choices === 'loading' ? (
            <Item disabled>
              {t('components.agentSessionAccountMove.loading', 'Loading accounts…')}
            </Item>
          ) : choices === 'failed' || choices === 'no-session' ? (
            <>
              <Item disabled>
                {choices === 'failed'
                  ? t('components.agentSessionAccountMove.loadFailed', 'Could not load accounts.')
                  : t(
                      'components.agentSessionAccountMove.noSession',
                      'Orca does not know which conversation this terminal runs.'
                    )}
              </Item>
              <Item
                onSelect={(event) => {
                  event.preventDefault()
                  onRetry()
                }}
              >
                <RotateCw className="size-3.5 shrink-0" />
                {t('components.agentSessionAccountMove.retry', 'Try again')}
              </Item>
            </>
          ) : (
            choices.map((choice) => (
              <Item
                key={choice.id ?? 'system-default'}
                disabled={choice.current || choice.needsSignIn || choice.otherOrganization}
                onSelect={() => onPick(choice)}
              >
                <span className="flex size-3.5 shrink-0 items-center justify-center">
                  {choice.current ? <Check className="size-3.5" /> : null}
                </span>
                <span className="min-w-0 flex-1 truncate">{choice.label}</span>
                {choice.needsSignIn ? (
                  <span className="ml-3 text-xs text-muted-foreground">
                    {t('components.agentSessionAccountMove.needsSignIn', 'Sign in first')}
                  </span>
                ) : choice.otherOrganization ? (
                  <span className="ml-3 text-xs text-muted-foreground">
                    {t(
                      'components.agentSessionAccountMove.otherOrganizationHint',
                      'Other organization'
                    )}
                  </span>
                ) : null}
              </Item>
            ))
          )}
        </SubContent>
      </Sub>
      {separator === 'after' ? <Separator /> : null}
    </>
  )
}
