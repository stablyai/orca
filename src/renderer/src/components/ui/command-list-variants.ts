import { cva } from 'class-variance-authority'
import { menuSeparatorVariants } from './menu-item'

export const commandGroupVariants = cva(
  'overflow-hidden text-foreground [&_[cmdk-group-heading]]:text-muted-foreground',
  {
    variants: {
      variant: {
        default:
          'p-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium',
        search:
          'p-1.5 [&:not(:first-child)]:pt-0 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-medium',
        menu: 'p-0 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-[5px] [&_[cmdk-group-heading]]:pb-[3px] [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-semibold',
        // Rows of a `lane` list, whose scrollbar lane is their right inset.
        lane: 'py-1 pr-0 pl-2'
      }
    },
    defaultVariants: { variant: 'default' }
  }
)

export const COMMAND_ITEM_BASE_CLASS =
  'relative flex cursor-default gap-2 select-none items-center rounded-sm px-2 py-1.5 text-sm outline-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-4'

export const commandItemVariants = cva('', {
  variants: {
    selection: {
      default: '',
      subtle:
        'data-[selected=true]:bg-foreground/6 data-[selected=true]:text-popover-foreground dark:data-[selected=true]:bg-foreground/8',
      palette: 'jump-palette-item',
      menu: 'data-[selected=true]:bg-black/8 data-[selected=true]:text-popover-foreground dark:data-[selected=true]:bg-white/14'
    },
    density: {
      default: '',
      workspace: 'px-3 py-2 text-xs',
      search: 'h-8 gap-2.5 rounded-md px-2 py-0 text-[13px] leading-4',
      lane: 'h-8 gap-2.5 rounded-md px-1.5 py-0 text-[13px] leading-4',
      flush: 'p-0',
      menu: 'rounded-md px-2.5 py-[5px] text-[13px] leading-4',
      // Title + subtitle rows in a field-anchored picker: 40px with the check column 6px in from a p-1 list.
      picker: 'min-h-10 gap-2 rounded-md py-1 pr-1 pl-1.5'
    },
    // Cmd+J's workspace row box: titles share one column across row kinds.
    shape: {
      default: '',
      'palette-row':
        'group mx-0.5 flex cursor-pointer items-center gap-3 rounded-lg border border-transparent px-3 py-2.5 text-left transition-[background-color,border-color,box-shadow] data-[selected=true]:border-border data-[selected=true]:bg-accent data-[selected=true]:text-foreground'
    },
    emphasis: { default: '', pinned: 'bg-muted/35' }
  },
  defaultVariants: { selection: 'default' }
})

export const commandSeparatorVariants = cva('', {
  variants: {
    variant: { default: '-mx-1 h-px bg-border', menu: menuSeparatorVariants() }
  },
  defaultVariants: { variant: 'default' }
})

export const commandListVariants = cva(
  'max-h-[min(400px,60vh)] overflow-y-auto overflow-x-hidden scrollbar-sleek scroll-pb-4 scroll-pt-4',
  {
    variants: {
      variant: {
        default: '',
        search: 'can-hover:[&:not(:hover)]:[scrollbar-color:transparent_transparent]',
        palette:
          'px-2.5 pb-2.5 pt-2 scroll-pb-2.5 scroll-pt-2 [scrollbar-gutter:stable] [&_[cmdk-list-sizer]]:flow-root',
        // For a list without a search field: it takes focus itself and its highlighted row shows that.
        menu: 'py-1 outline-none',
        // Reserves the 8px scrollbar lane, keeps keyed rows clear of sticky headings and the bottom fade, and
        // names its scroll so `.command-list-fade` can follow it.
        lane: 'worktree-sidebar-scrollbar scroll-pt-8 scroll-pb-7 [scroll-timeline:--command-list_block]'
      }
    },
    defaultVariants: { variant: 'default' }
  }
)

export const commandInputVariants = cva('flex items-center bg-muted/30 px-3 py-1', {
  variants: {
    variant: {
      default: 'border-b border-border',
      framed: 'rounded-md border border-input',
      menu: 'h-8 border-b border-menu-separator bg-transparent px-2.5 py-0',
      pill: 'h-9 rounded-md border border-transparent bg-muted/70 px-2.5 py-0 transition-[background-color,border-color] focus-within:border-border focus-within:bg-background',
      // 36px search over `picker` rows; px-2.5 puts the icon on the rows' check column.
      search: 'h-9 shrink-0 border-b border-border bg-transparent px-3.5 py-0',
      picker: 'h-9 border-b border-border px-2.5 py-0',
      palette:
        'rounded-lg border border-border/55 bg-muted/28 px-3 py-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]'
    }
  },
  defaultVariants: { variant: 'default' }
})

// Why outline-none: a list without a search field takes focus itself; its highlighted row shows focus.
export const commandVariants = cva(
  'flex h-full w-full flex-col overflow-hidden rounded-md outline-none',
  {
    variants: {
      surface: {
        default: 'bg-popover text-popover-foreground',
        inline: 'bg-transparent text-foreground',
        menu: 'rounded-none bg-transparent text-foreground'
      },
      density: {
        default: '',
        // Why: matches DropdownMenuItem type so a searchable picker reads like its sibling menus.
        menu: '[&_[cmdk-item]]:py-[4px] [&_[cmdk-item]]:text-[12px]',
        // Why: the agent picker's compact list: inset pill search over rounded 32px model rows.
        model: [
          '[&_[cmdk-group]]:p-1',
          '[&_[cmdk-item]]:h-8 [&_[cmdk-item]]:rounded-md [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-0 [&_[cmdk-item]]:text-[13px]'
        ],
        // Why: the in-chat switcher's full-bleed 36px square rows matching the approved mock.
        switcher:
          'rounded-none [&_[cmdk-group]]:p-0 [&_[cmdk-item]]:h-9 [&_[cmdk-item]]:cursor-pointer [&_[cmdk-item]]:gap-2 [&_[cmdk-item]]:rounded-none [&_[cmdk-item]]:px-2.5 [&_[cmdk-item]]:py-0 [&_[cmdk-item]]:text-[13px] [&_[cmdk-item]]:leading-[18.57px]',
        // Why: a flat launcher card (split-pane landing): field on a divider over a fixed-height list of 36px rows.
        card: [
          'rounded-[12px] border border-border',
          // Field height, list padding, list height (5 rows + padding) and field inset (list padding + row px, so icons align) move as one set.
          '[&_[data-cmdk-input-wrapper]]:h-10 [&_[cmdk-list]]:p-2 [&_[cmdk-list]]:h-[196px] [&_[data-cmdk-input-wrapper]]:px-[18px]',
          '[&_[data-cmdk-input-wrapper]]:gap-2.5 [&_[data-cmdk-input-wrapper]]:bg-transparent [&_[data-cmdk-input-wrapper]]:py-0 [&_[data-cmdk-input-wrapper]>svg]:mr-0 [&_[data-cmdk-input-wrapper]>svg]:opacity-80',
          '[&_[cmdk-input]]:h-full [&_[cmdk-input]]:py-0 [&_[cmdk-input]]:leading-none [&_[cmdk-input]]:text-ellipsis [&_[cmdk-group]]:p-0',
          '[&_[cmdk-item]]:h-9 [&_[cmdk-item]]:gap-2.5 [&_[cmdk-item]]:rounded-[7px] [&_[cmdk-item]]:px-2.5 [&_[cmdk-item]]:py-0'
        ]
      }
    },
    compoundVariants: [
      {
        density: 'menu',
        className:
          '[&_[cmdk-empty]]:text-[12px] [&_[cmdk-input-wrapper]_svg]:size-3.5 [&_[cmdk-input]]:h-8 [&_[cmdk-input]]:text-[12px] [&_[cmdk-item]]:rounded-md [&_[cmdk-item]]:leading-[17px] [&_[cmdk-item]]:font-[450]'
      }
    ],
    defaultVariants: { surface: 'default', density: 'default' }
  }
)
