import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import * as Slot from 'radix-ui/slot'

import { cn } from '@/lib/class-names'
import { ignoreHeldKey } from './held-key-guard'

const outlineButtonClasses =
  'border border-border bg-background text-foreground shadow-xs hover:border-muted-foreground/35 hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50'

const outlineMutedClasses =
  'border border-border bg-background text-muted-foreground shadow-xs hover:border-muted-foreground/35 hover:text-foreground dark:border-input dark:bg-input/30'

const mutedGhostButtonClasses =
  'text-muted-foreground hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50'

const choiceToggleClasses =
  'transition-none aria-pressed:border-ring aria-pressed:bg-secondary aria-pressed:text-foreground dark:aria-pressed:border-ring dark:aria-pressed:bg-secondary'

const disabledOnAccentButtonClasses =
  'disabled:bg-accent disabled:text-muted-foreground disabled:opacity-100 disabled:hover:bg-accent disabled:hover:text-muted-foreground'

// Disabled composer actions read as neutral grey, never faded --primary accent.
const composerDisabledButtonClasses =
  'disabled:bg-foreground/12 disabled:text-muted-foreground disabled:opacity-100'

// A focus ring drawn inside the button, for controls at the edge of a clipped list or pane.
const insetFocusRingClasses =
  'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md cursor-pointer text-sm font-medium whitespace-nowrap transition-[color,background-color,opacity] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        'composer-primary': `bg-primary text-primary-foreground hover:bg-primary/90 ${composerDisabledButtonClasses}`,
        'composer-secondary': `bg-secondary text-secondary-foreground hover:bg-secondary/80 ${composerDisabledButtonClasses}`,
        destructive:
          'bg-destructive text-white hover:bg-destructive/90 focus-visible:border-destructive focus-visible:ring-destructive/40 dark:bg-destructive/60 dark:focus-visible:ring-destructive/50',
        // A solid affirmative action; the green flips with the theme, so take the surface ink.
        success:
          'bg-status-success text-background hover:bg-status-success/90 focus-visible:border-status-success focus-visible:ring-status-success/40',
        // A solid caution; amber stays light in both themes, so black text keeps it readable.
        warning:
          'bg-status-warning text-black hover:bg-status-warning/90 focus-visible:border-status-warning focus-visible:ring-status-warning/40',
        outline: outlineButtonClasses,
        // A quiet outlined action on an empty surface (e.g. "More templates"): muted until hovered.
        'outline-muted': `${outlineMutedClasses} hover:bg-accent dark:hover:bg-input/50`,
        // `outline-muted` that fills over its hover (see rich-markdown-editor.css), then turns grey with no transition, which would blink.
        'page-starter': `${outlineMutedClasses} relative isolate data-preview:border-muted-foreground/35 data-preview:text-foreground data-preview:transition-none data-[preview=shown]:bg-accent dark:data-[preview=shown]:bg-input/50`,
        'orchestration-tab': `${outlineButtonClasses} border-(--crew-border) bg-(--crew-surface) text-card-foreground shadow-floating dark:border-(--crew-border) dark:bg-(--crew-surface) dark:hover:bg-accent dark:hover:text-accent-foreground`,
        // `outline` with no fill of its own, on a comment card.
        'outline-clear':
          'border border-border text-foreground hover:bg-foreground/6 dark:border-input',
        // An outline that must read as a control on a card: its border reaches 3:1 in both themes.
        'outline-strong': `${outlineButtonClasses} border-muted-foreground/75 hover:border-muted-foreground dark:border-muted-foreground/60 dark:hover:border-muted-foreground`,
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        // A tonal pill in dense app/connector rows: slightly higher contrast and a 1px inset hairline than shared `secondary`.
        'secondary-pill':
          'bg-[color-mix(in_srgb,var(--secondary),var(--secondary-foreground)_4.5%)] text-secondary-foreground outline-solid outline-1 -outline-offset-1 outline-black/12 hover:bg-[color-mix(in_srgb,var(--secondary),var(--secondary-foreground)_10.5%)] dark:bg-[color-mix(in_srgb,var(--secondary),var(--secondary-foreground)_6.5%)] dark:outline-white/12 dark:hover:bg-[color-mix(in_srgb,var(--secondary),var(--secondary-foreground)_11.5%)]',
        // A borderless secondary answer on a raised card, where `secondary` would barely show.
        'quiet-fill': 'bg-foreground/7 text-foreground hover:bg-foreground/12',
        // A notice's one solid call to action, filled with the theme's accent (its link colour, which
        // each theme sets) and the label derived for it; the built-in accent when no label reads on
        // the theme's. Hover moves 12% toward the neutral opposite of that label (see main.css), so
        // it darkens under a light label and lightens under a dark one.
        'theme-accent':
          'bg-theme-accent-fill text-theme-accent-foreground hover:bg-theme-accent-fill-hover',
        'notice-primary': 'bg-popover-foreground text-popover transition-none hover:underline',
        ghost: 'hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
        'code-chip':
          'bg-muted font-mono font-normal text-foreground hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 [&_svg]:text-muted-foreground',
        'chat-ghost':
          'hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-chat-foreground-strong forced-colors:focus-visible:outline-solid forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-offset-1 forced-colors:focus-visible:outline-[Highlight]',
        // A quiet secondary action under a title, such as a toast's "Show list": muted until hovered.
        'ghost-muted': mutedGhostButtonClasses,
        // `ghost-muted` that turns full foreground on hover, for a lone icon.
        'ghost-muted-strong':
          'text-muted-foreground hover:bg-accent hover:text-foreground dark:hover:bg-accent/50',
        // `ghost-muted` at the edge of a clipped pane, where an outset focus ring would lose a side.
        'ghost-muted-inset': `${mutedGhostButtonClasses} ${insetFocusRingClasses}`,
        // `ghost-muted` for a quiet Remove that turns red only while hovered.
        'ghost-muted-destructive':
          'text-muted-foreground hover:bg-accent hover:text-destructive dark:hover:bg-accent/50',
        // `ghost-muted` for a Details toggle that stays filled while its list is open.
        'ghost-muted-disclosure': `${mutedGhostButtonClasses} aria-expanded:bg-accent aria-expanded:text-accent-foreground`,
        // `ghost-muted` at body weight for a choice under the start page's box, filled while its list is open.
        'choice-chip': `${mutedGhostButtonClasses} font-normal aria-expanded:bg-accent aria-expanded:text-foreground`,
        'choice-toggle': `${outlineButtonClasses} dark:bg-transparent ${choiceToggleClasses}`,
        'choice-toggle-quiet': `${mutedGhostButtonClasses} border border-transparent ${choiceToggleClasses}`,
        // `outline` for a toggle that stays filled while its panel is open.
        'outline-disclosure': `${outlineButtonClasses} aria-expanded:bg-accent dark:aria-expanded:bg-accent`,
        // `outline-disclosure` for a form field, whose dark border also turns red while invalid.
        'outline-disclosure-field': `${outlineButtonClasses} aria-expanded:bg-accent dark:aria-expanded:bg-accent dark:aria-invalid:border-destructive`,
        // A row action over its hovered row's accent fill, where ghost's accent hover would not show.
        'ghost-on-accent': `text-accent-foreground hover:bg-foreground/10 ${disabledOnAccentButtonClasses}`,
        // `ghost-on-accent` at a clipped list's edge, where an outset ring would lose a side.
        'ghost-on-accent-inset': `text-accent-foreground hover:bg-foreground/10 ${disabledOnAccentButtonClasses} ${insetFocusRingClasses}`,
        // `ghost-on-accent`'s outlined partner: outline's accent hover would not show on the accent fill.
        'outline-on-accent': `${outlineButtonClasses} hover:bg-foreground/5 ${disabledOnAccentButtonClasses} disabled:border-border disabled:shadow-none disabled:hover:border-border dark:disabled:border-border dark:disabled:bg-accent dark:disabled:hover:bg-accent`,
        disclosure:
          'text-xs focus-visible:ring-inset hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
        'ghost-inset': `hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 transition-colors ${insetFocusRingClasses}`,
        // Keep icon states visible on muted fields, which share accent's light-theme fill.
        'muted-field-icon':
          'text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground focus-visible:bg-foreground/[0.08] focus-visible:text-foreground aria-expanded:bg-foreground/[0.08] aria-expanded:text-foreground data-[state=open]:bg-foreground/[0.08] data-[state=open]:text-foreground aria-pressed:bg-foreground/15 aria-pressed:text-foreground data-[active=true]:bg-foreground/15 data-[active=true]:text-foreground',
        // The head queued card's Steer: ghost, filled as the primary while the composer previews Steer queued.
        'queued-head-steer':
          'hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 [[data-native-chat-root]:has([data-native-chat-steer-preview=steer-queued])_&]:bg-primary [[data-native-chat-root]:has([data-native-chat-steer-preview=steer-queued])_&]:text-primary-foreground',
        link: 'text-primary underline-offset-4 hover:underline',
        // A link in muted prose that must read as clickable at rest, such as a held ask's "send anyway":
        // foreground, always underlined, at the sentence's weight.
        'link-underlined':
          'font-normal text-foreground underline underline-offset-2 focus-visible:ring-2',
        // A quiet secondary link, such as a dialog footer's "Manual steps".
        'link-muted':
          'text-muted-foreground underline-offset-4 hover:text-foreground hover:underline',
        // A body-weight link beside muted status text, such as "Couldn't check devbox  Retry": foreground so it reads as a link, underlined on hover.
        'link-quiet': 'font-normal text-foreground underline-offset-4 hover:underline',
        // `link-quiet` in the grey of the text around it, such as the fallbacks beside a pairing code.
        'link-quiet-muted':
          'font-normal text-muted-foreground underline-offset-4 hover:text-foreground hover:underline',
        // A link-style action on an error line, e.g. "Delete anyway" under a failed row.
        'destructive-link': 'text-destructive underline-offset-4 hover:underline',
        'menu-launch':
          'min-w-0 flex-1 justify-start rounded-l-[7px] rounded-r-none text-foreground',
        'menu-segment': 'rounded-l-none border-l border-border',
        // A row's trailing chevron in a menu list: spacing separates it, not a rule.
        'menu-segment-flush': 'rounded-l-none',
        'pane-title': 'pane-title-split-trigger',
        'pane-title-close': 'pane-title-close',
        // A quiet row's Remove: text only until hover, so it does not compete with the row's actions.
        'ghost-destructive':
          'text-destructive hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/15',
        'ghost-success':
          'text-status-success hover:bg-status-success/10 hover:text-status-success dark:hover:bg-status-success/15',
        'ghost-warning':
          'text-status-warning-text hover:bg-status-warning/10 hover:text-status-warning-text dark:hover:bg-status-warning/15',
        // A status that is also its fix, e.g. "Update in Slack": loud colour, link weight.
        'warning-link': 'text-status-warning-foreground underline-offset-4 hover:underline',
        // An inline action in a menu row, e.g. an account's Sign in: accent text, underlined while hovered or highlighted.
        'theme-accent-link': `text-theme-accent underline-offset-4 hover:underline focus:underline ${insetFocusRingClasses}`,
        // A quiet filled action inside a menu, e.g. the account card's Sign in. `!` beats the menu item's
        // row radius, padding and transparent focus fill; the ring skips :hover as Radix focuses on hover.
        'soft-fill':
          'rounded-sm! bg-foreground/10 has-[>svg]:px-2.5! text-foreground hover:bg-foreground/18! focus-visible:bg-foreground/18! focus-visible:ring-0 dark:hover:bg-foreground/20! dark:focus-visible:bg-foreground/20! [&:focus-visible:not(:hover)]:ring-2 [&:focus-visible:not(:hover)]:ring-ring [&:focus-visible:not(:hover)]:ring-inset',
        // A chat notice's quiet icon tool: faint until hovered or open; pressed fills with the theme accent.
        'chat-tool':
          'text-chat-foreground-faint hover:bg-accent hover:text-chat-foreground aria-expanded:bg-accent aria-expanded:text-chat-foreground aria-pressed:bg-theme-accent/16 aria-pressed:text-theme-accent aria-pressed:hover:bg-theme-accent/22 aria-pressed:hover:text-theme-accent',
        // The chat media viewer (theme-adaptive frosted chrome): active affirmative action in mark blue.
        'media-note':
          'bg-media-note text-media-note-foreground hover:bg-media-note-hover focus-visible:ring-media-note-ring',
        // Standalone floating button over the scrim (e.g. top-right Close).
        'media-tool':
          'border border-media-surface-border bg-media-surface text-media-paper-foreground backdrop-blur-md hover:bg-media-surface-hover focus-visible:ring-media-note-ring aria-disabled:opacity-40',
        // Quiet icon or compact text control inside the bottom floating dock.
        'media-dock-ghost':
          'text-media-paper-foreground/85 hover:bg-media-surface-hover hover:text-media-paper-foreground focus-visible:ring-media-note-ring aria-disabled:opacity-35',
        // Monochrome primary action inside the floating dock at rest (switches to `media-note` when active).
        'media-dock-cta':
          'bg-media-paper-foreground/10 text-media-paper-foreground hover:bg-media-paper-foreground/16 focus-visible:ring-media-note-ring aria-disabled:opacity-40',
        // A quiet action in a note's box.
        'media-paper-ghost':
          'text-media-paper-muted hover:bg-media-paper-hover hover:text-media-paper-foreground focus-visible:ring-media-note/50',
        // A pull request's Merge: the one solid green action, in both themes.
        merge: 'bg-workspace-status-review text-white hover:bg-workspace-status-review/90',
        // A small red failure chip the user can open, e.g. a failed rebase.
        'destructive-chip':
          'border border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/15 hover:text-destructive',
        // `destructive-chip` in the status colours a plugin's tone names.
        'success-chip':
          'border border-status-success-border bg-status-success-background text-status-success hover:bg-status-success/15 hover:text-status-success',
        'warning-chip':
          'border border-status-warning-border bg-status-warning-background text-status-warning-text hover:bg-status-warning/15 hover:text-status-warning-text',
        // A sidebar card details-row chip (e.g. agent mark stack): no background fill, subtle text emphasis on hover or while expanded.
        'sidebar-chip':
          'text-muted-foreground hover:text-worktree-sidebar-foreground aria-expanded:text-worktree-sidebar-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
        // A filled sidebar card details-row chip (e.g. inline child worktree toggle): separates clearly from idle and active sidebar cards in every theme.
        'sidebar-chip-filled':
          'border border-worktree-sidebar-foreground/8 bg-worktree-sidebar-foreground/8 text-worktree-sidebar-foreground hover:bg-worktree-sidebar-foreground/14 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring dark:border-worktree-sidebar-foreground/10 dark:bg-worktree-sidebar-foreground/10 dark:hover:bg-worktree-sidebar-foreground/16',
        // Borderless tab-strip pill action (e.g. Move back in popped-out window headers).
        'strip-pill':
          '[-webkit-app-region:no-drag] border border-transparent bg-pill-hover-bg text-tab-inactive-foreground hover:bg-pill-active-bg hover:text-tab-active-foreground focus-visible:ring-1 focus-visible:ring-ring dark:hover:bg-pill-active-bg forced-colors:border-[ButtonText]',
        // Borderless tab-strip icon trigger matching the strip's + button.
        'strip-icon':
          '[-webkit-app-region:no-drag] text-tab-inactive-foreground hover:bg-pill-hover-bg hover:text-tab-active-foreground focus-visible:ring-1 focus-visible:ring-ring dark:hover:bg-pill-hover-bg'
      },
      size: {
        default: 'h-9 px-4 py-2 has-[>svg]:px-3',
        'menu-header':
          'h-9 justify-start gap-2.5 rounded-none border-b border-border px-3.5 text-[13px] font-normal has-[>svg]:px-3.5',
        'menu-row':
          "h-7 justify-start gap-2 px-2 text-[13px] font-normal has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        'choice-row':
          'h-auto min-h-13 w-full justify-start gap-3 px-2 py-1.75 text-left leading-5 font-normal whitespace-normal has-[>svg]:px-2',
        'code-chip':
          "h-6 gap-1.5 rounded-sm px-1.75 text-xs has-[>svg]:px-1.75 [&_svg:not([class*='size-'])]:size-3",
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        // `xs` at 11px with tighter horizontal padding for equal-width paired buttons in narrow sidebars.
        'xs-tight': "h-6 gap-1 rounded-md px-1 text-2xs [&_svg:not([class*='size-'])]:size-3",
        // `xs` at 13px with a 6px radius, for the one action in a 36px browser notice bar.
        'xs-notice': 'h-6 gap-1 rounded-sm px-2.5 text-[13px]',
        // `sm` at 13px/600, for primary and ghost action buttons inside toast cards.
        'sm-notice': 'h-8 gap-1.5 rounded-[9px] px-3 text-[13px] font-semibold',
        // The Pull request sidebar's one main button, on its 13px text; its arrow is `icon-sm`.
        'sidebar-primary': 'h-8 gap-1.5 rounded-md px-3 text-[13px] @max-[240px]:px-2',
        // `xs` trimmed to its text, for an action inside a 32px status line.
        'xs-compact':
          "h-5 gap-1 rounded-md px-1.5 py-0.5 text-xs [&_svg:not([class*='size-'])]:size-3",
        // A `link` inside a sentence: no box of its own, so it wraps with the text and lines up with its edge.
        inlineText:
          "h-auto gap-1 rounded-sm p-0 align-baseline text-xs [&_svg:not([class*='size-'])]:size-3",
        // `inlineText` at the surrounding sentence's own size and line height, for prose not set in text-xs.
        inlineInherit:
          "h-auto gap-1 rounded-sm p-0 align-baseline text-[length:inherit] leading-[inherit] [&_svg:not([class*='size-'])]:size-3",
        inline: 'h-6 gap-1 px-0 has-[>svg]:px-0',
        // A ghost name inside a row label: `inline`'s height, padded so its hover fill clears the text.
        inlineChip: 'h-6 gap-1 px-1.5',
        sm: 'h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5',
        choice: 'h-7 gap-1.5 px-2 text-[13px] font-normal',
        // A rail page's header and toolbar bands: every control there is 28px.
        toolbar: 'h-7 gap-1.5 rounded-md px-2.5 text-xs has-[>svg]:px-2',
        'toolbar-pill': 'h-7 gap-1.5 rounded-full px-2.5 text-xs',
        // `toolbar` that collapses to a 28px square icon button below 480px.
        'toolbar-responsive':
          'h-7 gap-1.5 rounded-md px-2.5 text-xs has-[>svg]:px-2 max-[480px]:size-7 max-[480px]:px-0 max-[480px]:has-[>svg]:px-0',
        // 32px toolbar button matching `icon-sm` siblings; collapses to a 32px square icon at 600px and below.
        'sm-toolbar-responsive':
          'h-8 gap-1.5 rounded-md px-2.5 text-xs has-[>svg]:px-2 max-[601px]:size-8 max-[601px]:px-0 max-[601px]:has-[>svg]:px-0',
        'responsive-sm':
          'h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5 @max-xs:gap-1 @max-xs:px-1.5 @max-xs:text-xs @max-xs:has-[>svg]:px-1.5',
        pill: "h-7 gap-1.5 rounded-full px-3 text-xs [&_svg:not([class*='size-'])]:size-3",
        // The shared "Send N notes" button; send-notes-sm is for rows shorter than 36px.
        'send-notes': 'h-7 gap-1.5 rounded-md px-2.5 text-xs font-medium has-[>svg]:px-2.5',
        'send-notes-sm': 'h-6 gap-1.5 rounded-md px-2.5 text-xs font-medium has-[>svg]:px-2.5',
        menu: 'h-8 gap-2 px-2 py-1.5 text-xs leading-5',
        // A launch-menu row's label segment, matching DropdownMenuItem's `launch` rows.
        'menu-launch': 'h-9 gap-2 px-2 text-[13px] leading-4',
        // 28px and 32px form controls in the Pull request sidebar, on its 13px text.
        'sidebar-field': 'h-7 gap-1.5 rounded-md px-2 text-[13px] font-normal',
        'sidebar-action': 'h-8 gap-1.5 rounded-md px-3 text-[13px]',
        'sidebar-form': 'h-7 gap-1.5 rounded-md px-2 text-[13px]',
        lg: 'h-10 rounded-md px-6 has-[>svg]:px-4',
        icon: 'size-9',
        'icon-xs': "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        // The dictation pill's round finish button.
        'icon-xs-round': "size-6 rounded-full [&_svg:not([class*='size-'])]:size-3",
        'icon-sm': 'size-8',
        // Icon form of `toolbar`, for a rail page's 28px bands.
        'icon-toolbar': 'size-7 rounded-md',
        // The chat composer's round Send/Stop/Steer, and its compact form for one-line boxes.
        'icon-round': 'size-8 rounded-full pointer-coarse:size-10',
        'icon-round-compact': 'size-6 rounded-full pointer-coarse:size-8',
        // `icon-round` with words in it, for a Send that does something else first.
        'round-label': 'h-8 gap-1.5 rounded-full px-3.5 text-[13px] pointer-coarse:h-10',
        'icon-lg': 'size-10',
        // Matches the tab strip's 26px pill height (--pill-height).
        'strip-pill':
          "h-pill gap-1.5 rounded-md px-2 text-xs font-medium [&_svg:not([class*='size-'])]:size-3",
        'strip-icon': "h-pill w-pill rounded-md [&_svg:not([class*='size-'])]:size-3.5",
        chip: "h-4 gap-0.5 rounded px-0.5 text-[10px] leading-none has-[>svg]:px-0.5 [&_svg:not([class*='size-'])]:size-2.5",
        // A sidebar card details-row chip (e.g. inline child toggle): `chip`'s height with 6px horizontal padding and 4px gap.
        'chip-padded':
          "h-4 gap-1 rounded px-1.5 text-[10px] leading-none has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-2.5",
        // A fill-free sidebar card details-row chip (agent mark stack): `chip-padded`'s height and gap, flush with the row's left edge.
        'chip-flush':
          "h-4 gap-1 rounded px-0 text-[10px] leading-none has-[>svg]:px-0 [&_svg:not([class*='size-'])]:size-2.5"
      }
    },
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
)

const Button = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<'button'> &
    VariantProps<typeof buttonVariants> & {
      asChild?: boolean
    }
>(function Button(
  {
    className,
    variant = 'default',
    size = 'default',
    asChild = false,
    autoFocus,
    onKeyDown,
    ...props
  },
  ref
) {
  const Comp = asChild ? Slot.Root : 'button'

  return (
    <Comp
      ref={ref}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      autoFocus={autoFocus}
      // A button that takes focus by itself can appear under a key that is still held.
      onKeyDown={variant === 'destructive' || autoFocus ? ignoreHeldKey(onKeyDown) : onKeyDown}
      {...props}
    />
  )
})

export { Button, buttonVariants }
