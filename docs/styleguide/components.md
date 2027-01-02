# Component specs

Per-primitive detail behind [`docs/STYLEGUIDE.md`](../STYLEGUIDE.md#components). Read the section for the primitive you are adding or changing.

## Primitive conventions

The shadcn-style wrappers in `src/renderer/src/components/ui/` follow a consistent pattern:

- Most carry a `data-slot="<name>"` attribute on their root for CSS targeting — do not strip it. The non-shadcn helpers in this folder (`sonner`, `repo-multi-combobox`) don't follow this pattern and shouldn't be modeled when adding new primitives that should.
- Use `cn()` for class merging. Pass user `className` last so callers can override.
- Use `class-variance-authority` (CVA) for variants when there are multiple.
- Most wrap a Radix UI primitive. Exceptions are `command` (wraps `cmdk`), `sonner` (wraps `sonner`), and the visual-only wrappers (`badge`, `button-group`, `card`, `input`), which apply tokens and Tailwind utilities directly. Never reimplement headless behavior; extend the existing wrapper.

## Buttons (`button.tsx`)

Variants in priority order:

| Variant       | Use case                                                           |
| ------------- | ------------------------------------------------------------------ |
| `default`     | The single affirmative action in a flow.                           |
| `secondary`   | Lower-emphasis sibling next to a `default`.                        |
| `outline`     | Toolbar / standalone actions where a filled button feels heavy.    |
| `ghost`       | Icon buttons, list-row triggers, anywhere chrome should disappear. |
| `link`        | Inline text actions inside paragraphs.                             |
| `destructive` | Delete, discard, irreversible. Never for Cancel.                   |

Sizes are defined in `button.tsx` (`default`, `sm`, `xs`, `lg`, plus `icon`, `icon-xs`, `icon-sm`, `icon-lg`). Match the size to the surrounding row height — don't drop a `default` button into a 28px toolbar.

Buttons inside `DialogFooter` get an outline on hover, a solid `ring` outline on keyboard focus (`:focus-visible`, so an auto-focused action usually shows no ring when the dialog opens from a click; Chromium may still show it after keyboard input), and a closer outline while pressed (see `main.css`). Disabled and `aria-disabled` buttons skip these cues; a focusable `aria-disabled` button keeps the default `focus-visible` ring. Keep these cues scoped to dialog actions; elsewhere buttons use the default `focus-visible` ring only — toolbar and icon buttons should not get hover outlines.

## Picking the right primitive

| You want…                                                    | Reach for                                  | Don't use                             |
| ------------------------------------------------------------ | ------------------------------------------ | ------------------------------------- |
| Hover-only label on an icon-only button                      | `Tooltip`                                  | `HoverCard` (too heavy), title attr   |
| Hover preview of richer content (avatar + summary)           | `HoverCard`                                | `Tooltip` (no rich content)           |
| Click-revealed menu with actions                             | `DropdownMenu`                             | `Popover` with hand-rolled list       |
| Right-click contextual actions                               | `ContextMenu`                              | `DropdownMenu` (different invocation) |
| Click-revealed surface with arbitrary content (form, picker) | `Popover`                                  | `Dialog` (it traps focus and dims)    |
| Modal that demands a decision before you continue            | `Dialog`                                   | `Popover`, inline overlay             |
| Drawer / panel sliding in from an edge                       | `Sheet`                                    | `Dialog` centered                     |
| Single choice from a known list                              | `Select`                                   | Custom listbox                        |
| Single choice with search / fuzzy filtering                  | `Command` inside `Popover`                 | `Select` (no search)                  |
| Multi-select with search                                     | `repo-multi-combobox` (mirror its pattern) | Roll a new one                        |
| Transient confirmation ("Saved", "Copied")                   | `sonner` toast                             | `Dialog`, inline banner               |
| Persistent inline status ("3 errors")                        | inline text + `Badge`                      | toast (toasts disappear)              |

If you find yourself styling around a primitive (`<Popover>` to act like a `<Dialog>`, or vice versa), stop and reconsider — the focus-management semantics differ and a future contributor will be misled by the mismatch.

## Corner cards

One optional card shows at a time in the bottom-right stack. Before adding one, check that a card is needed at all: a `Badge`, an empty state or a line in Settings interrupts nobody.

Take the first row that fits. If two seem to fit, or none does, it is a `promo`.

| Ask                                                                                       | Kind                 | When it shows                                                                      |
| ----------------------------------------------------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------- |
| Is something broken, running now, required, or the answer to what the user just did?      | none, skips the line | At once, beside any other card                                                     |
| Is there a new version of Orca?                                                           | none, skips the line | At once, until closed; an open `update` or `promo` steps aside and returns later   |
| Did Orca already change how the user's own setup behaves, and might they want to undo it? | `notice`             | First in line; replaces an open `update` or `promo`                                |
| Is there a newer version of something else, such as an agent CLI?                         | `update`             | After notices                                                                      |
| Is it a new feature, a tip, a request or feedback?                                        | `promo`              | 24 hours after the last one was closed, once Orca has gone 3 minutes without input |

"We shipped something new" is a `promo`, however important it feels. It is a `notice` only if the user's setup works differently without them choosing it.

Nothing may wait forever. After a day:

- a card nobody closed goes behind the others, and still comes back;
- a `promo` kept waiting only for a 3-minute break takes a 30-second one;
- an `update` or `promo` kept waiting by an open Orca update card may show beside it.

Any card also waits 10 minutes after another one closes. The sidebar's card style chooser predates the line and is the one exception.

To add one:

1. Add its id and kind to `CORNER_CARDS` in `src/renderer/src/lib/notifications/corner-card-turns.ts`. Its place within the kind is its place in line; a new feature goes at the top of the promos.
2. Render it inside `NotificationCardStack` only while `useCornerCardTurn(id, due)` is true. It is the only way in: no dialog or toast opens unasked. A card that needs more room opens its dialog from a button.
3. Keep `due` true until the user answers, and save "seen" on that answer, not when the card shows. The card can step aside or outlive a restart, and must come back.
4. Closing a card ends it: no follow-up card or toast.
5. Count a `promo` with `promo_card_action` (`lib/notifications/promo-card-telemetry.ts`): `shown` once per profile, then `accepted` or `dismissed`. Add its id to the event's schema.

## Tooltips

Tooltips exist to _name_ a control whose meaning isn't obvious from its appearance. They are not the place to teach, persuade, or warn — anything users need to read while acting belongs in the visible UI.

- **Use a tooltip when:** an icon-only button or compact chip needs a label. Toolbar icons, badges with abbreviations, truncated paths.
- **Don't use a tooltip when:** the control already has a visible label, the content is interactive (links, buttons), or the message is critical (errors, blocking warnings — those go inline).
- **Mounting:** the global `<TooltipProvider>` lives at the App root. Tooltips wait 600 ms on each hover; don't nest a second `TooltipProvider` unless a tightly-scoped surface needs a longer delay.
- **Trigger pattern:** wrap the trigger element with `<TooltipTrigger asChild>` so the tooltip's accessibility props attach to the button (not a wrapper span). This is required for keyboard focus to surface the tooltip.
- **Placement:** default `side="top" sideOffset={4}` — match the toolbar pattern in `sidebar/SidebarToolbar.tsx`. Pick a different side only when the default would clip against the viewport.
- **Shortcut chips inside tooltips:** if the action has a keyboard shortcut, append `<ShortcutKeyCombo />` rather than baking the keys into the label string. The chips render correctly per platform; baked-in strings drift.

```tsx
<Tooltip>
  <TooltipTrigger asChild>
    <Button variant="ghost" size="icon-sm" onClick={openSettings}>
      <Settings />
    </Button>
  </TooltipTrigger>
  <TooltipContent side="top" sideOffset={4}>
    Settings
  </TooltipContent>
</Tooltip>
```

## Icons

Icons come from **`lucide-react`**. Don't import a second icon library.

- **Default size:** `size-4`. `Button` auto-applies this to any `<svg>` it contains via `[&_svg:not([class*='size-'])]:size-4`, so most call sites don't need to set a size on the icon.
- **`size-3` / `size-3.5`:** for metadata, captions, and dense list rows where `size-4` is too loud.
- **`size-7`+:** for featured/empty-state hero icons only.
- **Stroke width:** lucide's default. Don't override per-icon.
- **Color:** inherit from surrounding text — `text-muted-foreground` for secondary, `text-destructive` for destructive, etc. Don't apply a token to the SVG directly when the parent already carries the right color.
- **Spinner:** the canonical loading icon is `<Loader2 className="size-4 animate-spin" />`. For 3s+ multi-step work, prefer a label that names the stage ("Cloning…" → "Installing…") over an unlabeled spinner. See [in-flight feedback](./ux-rules.md#1-match-in-flight-feedback-to-perceived-duration).

## Keyboard shortcut chips

Use **`<ShortcutKeyCombo />`** from `src/renderer/src/components/ui/ShortcutKeyCombo.tsx`. It renders a consistent key-cap style and inserts a `+` separator on Windows/Linux (Mac shows adjacent glyphs, no separator). It does **not** transform key strings — the _caller_ picks the platform-appropriate labels and passes them in:

```tsx
const isMac = navigator.userAgent.includes('Mac')
const mod = isMac ? '⌘' : 'Ctrl'
const shift = isMac ? '⇧' : 'Shift'
<ShortcutKeyCombo keys={[mod, shift, 'N']} />
```

See `Landing.tsx` for the canonical pattern. Don't roll a one-off `<kbd>` — kbd chips drift in shape and color across the app fast if everyone styles their own.

Where shortcuts surface in the UI:

- **Tooltips on icon buttons** — append the chip after the label, trailing.
- **Dropdown / context-menu items** — use `<DropdownMenuShortcut>` (or its context-menu equivalent) for the right-aligned chip; don't position one yourself.
- **Never on Cancel, Dismiss, or `link`-variant inline actions** — see [the back-out path](./ux-rules.md#3-dont-overload-the-back-out-path).

**The label MUST match the actual binding for the platform.** If the keyboard handler reads `metaKey` on Mac and `ctrlKey` elsewhere, the chip must show `⌘` on Mac and `Ctrl` elsewhere. Mismatched chips are worse than no chip.

## Form anatomy

The pattern in `src/renderer/src/components/settings/form-controls/SettingsFormControls.tsx` is the house style for any label + control + helper text. Match it for new forms:

- **Outer stack:** `space-y-3` for full-section forms (`ThemePicker`); `space-y-2` for compact single-control fields (`ColorField`, `NumberField`). Pick by density, not preference.
- **Label group:** `space-y-1` containing `<Label>` and a description in `text-xs text-muted-foreground`.
- **Control:** the shadcn primitive (`<Input>`, `<Select>`, etc.). Errors surface via `aria-invalid`; the input primitive already maps that to a destructive ring — don't paint your own.
- **Validation.** Keep submit available for missing or invalid input. On submit, show the reason under the field with `useFieldError` or `useRequiredField` from `ui/field-error`. Reserve toasts for errors unrelated to a specific field.
- **Layout.** In a single-field dialog, give the input the full row and place the submit button on the row below the error. Check that long messages wrap at the narrowest supported width.
- **Trailing metadata:** `text-2xs text-muted-foreground` below the control (e.g., "Current: 14px · Default: 13px"), not next to the label.

## Scrollbars

Three scrollbar classes are defined globally in `main.css`. Apply one of these to overflow containers; don't write a fourth style.

- **`.scrollbar-sleek`** — the default thin, neutral scrollbar for sidebars, lists, popovers. Pair with `.scrollbar-sleek-parent` on a hover-target ancestor if you want the thumb to fade in only on parent hover.
- **`.scrollbar-editor`** — slightly heavier, used inside Monaco-adjacent surfaces.
- **`.worktree-sidebar-scrollbar`** — a fixed 8px custom lane, reserved whether or not the list overflows, so rows keep the same width at rest, on hover and as the list grows. Both standard scrollbar properties stay `auto` (even when combined with `.scrollbar-sleek`, hover included), because Chromium ignores `::-webkit-scrollbar` while either is set. The thumb stays visible at rest whenever the list overflows (and hides during section drag via `data-sidebar-drag-active`). In the right sidebar, use it only where the lane replaces an 8px right inset; full-width rows would look lopsided.
