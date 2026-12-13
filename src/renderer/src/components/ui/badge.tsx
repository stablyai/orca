import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import * as Slot from 'radix-ui/slot'

import { cn } from '@/lib/class-names'

const badgeVariants = cva(
  'inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-[color,box-shadow] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-focus-ring aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground [a&]:hover:bg-primary/90',
        secondary: 'bg-secondary text-secondary-foreground [a&]:hover:bg-secondary/90',
        dot: 'bg-background text-foreground border-border shadow-xs dark:bg-secondary dark:border-white/20',
        destructive:
          'bg-destructive text-white focus-visible:ring-destructive/20 dark:bg-destructive/60 dark:focus-visible:ring-destructive/40 [a&]:hover:bg-destructive/90',
        outline:
          'border-border text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground',
        /** Compact outlined metadata tag (11px), e.g. Modified status in shortcut rows. */
        compactOutline:
          'border-border text-2xs text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground',
        /** Compact muted outlined tag (11px), e.g. Disabled status in shortcut rows. */
        compactMuted: 'border-border text-2xs text-muted-foreground',
        /** Compact subtle-bordered muted tag (11px), e.g. terminal routing hints in shortcut rows. */
        compactSubtle: 'border-border/70 text-2xs text-muted-foreground',
        ghost: '[a&]:hover:bg-accent [a&]:hover:text-accent-foreground',
        link: 'text-primary underline-offset-4 [a&]:hover:underline',
        /** Workspace execution-host context, quieter and squarer than status chips. */
        hostContext:
          'h-4 rounded border-border bg-[var(--host-badge,var(--accent))] px-1.5 py-0 text-[10px] leading-3.5 text-[var(--host-badge-foreground,var(--muted-foreground))] dark:border-border/50 dark:bg-[var(--host-badge,color-mix(in_oklab,var(--accent)_80%,transparent))]',
        /** A task label inside a dense reference row's metadata line. */
        // Quiet outline tag beside a row label (e.g. a plan requirement).
        tag: 'border-border px-1.5 py-0 text-2xs text-muted-foreground',
        /** Small uppercase success chip marking the live item in a list (e.g. the active build). */
        statusActive:
          'h-4 border-status-success-border bg-status-success-background px-1.5 text-[10px] font-semibold tracking-wide text-status-success uppercase',
        /** Tinted status pills for a check's result inside an error card. */
        statusFailed:
          'border-destructive/20 bg-destructive/10 px-1.5 py-0 text-2xs text-destructive-text dark:border-destructive/30',
        statusWarning:
          'border-status-warning-border bg-status-warning-background px-1.5 py-0 text-2xs text-status-warning-text',
        /** Sentence-case success pill beside a row label ("On", "Verified"), next to `tag` pills. */
        statusSuccess:
          'border-status-success-border bg-status-success-background px-1.5 py-0 text-2xs text-status-success',
        referenceLabel: 'h-3.5 border-border px-1 py-0 text-3xs font-normal text-muted-foreground',
        /** An uppercase kind label set before a banner title; takes its color from the parent. */
        paneLabel:
          'h-4 border-current/30 px-1.5 py-0 align-[1px] text-3xs font-semibold tracking-wider uppercase',
        /** Solid inverted square-rounded label set before a quiet pane banner title. */
        paneQuietLabel:
          'h-4 cursor-default rounded border-transparent bg-foreground px-1.5 py-0 text-2xs font-semibold leading-none text-background outline-none focus-visible:border-transparent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-quiet-banner-surface @max-[22rem]:px-1',
        /** High-contrast solid pill for the active account in Settings account cards. */
        accountTag:
          'h-4 gap-1 rounded border-transparent bg-foreground px-1.5 py-0 text-3xs font-semibold leading-none text-background',
        /** The account card's runtime tag, a step quieter than Active. */
        accountRuntimeTag:
          'h-4 rounded border-border px-1.5 text-3xs leading-none text-foreground/70',
        /** An account card's sign-in to fix, such as Needs re-auth. */
        accountAttentionTag:
          'h-4 rounded bg-destructive px-1.5 text-3xs leading-none text-white dark:bg-destructive/60',
        /** A caution next to a name, such as a community plugin asking for trust. */
        warning:
          'border-status-warning-border bg-status-warning-background text-status-warning-text',
        /** An approved or ready status next to a name, pairing with `warning`. */
        success: 'border-status-success-border bg-status-success-background text-status-success',
        /** A skill, file or bot sitting inline in the chat message box, ringed while selected. */
        promptPill:
          'max-w-full border-border bg-secondary px-1.5 py-0 align-baseline text-muted-foreground data-[selected=true]:ring-1 data-[selected=true]:ring-ring data-[muted=true]:border-dashed data-[muted=true]:opacity-70',
        /** Something listed but not offered yet, such as a coming-soon connector. */
        comingSoon: 'border-border font-normal text-muted-foreground',
        /** Who sent a chat message from another app, over its bubble; a button when it opens. */
        chatSender:
          'h-5 max-w-full border-chat-user-border px-2 text-2xs font-normal text-chat-foreground-faint focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [button&]:cursor-pointer [button&]:hover:bg-accent',
        /** Someone whose words a chat message carries as context only, such as a person without access. */
        chatContextSender:
          'h-5 max-w-full border-dashed border-chat-user-border px-2 text-2xs font-normal text-chat-foreground-faint'
      }
    },
    defaultVariants: {
      variant: 'default'
    }
  }
)

function Badge({
  className,
  variant = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'span'

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
