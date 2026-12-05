---
name: orca-chat-visuals
description: Show a chart, diagram, interactive demo, simulation, table, report or mockup inline in
  this Orca chat as an HTML page. Use when a visual would help the user understand your answer.
  Only available when the ORCA_CHAT_SCRATCH_DIR environment variable is set.
user-invocable: false
---

# Inline visuals in an Orca chat

Orca can show an HTML page inside your reply. Use one whenever a visual would make the answer
clearer: a diagram of how parts connect, a chart of numbers, a demo or simulation the user can
play with, a mockup of a screen. Keep the explanation in your reply text; the page holds only the
visual and its controls.

## Before you write one

Read the guide for the kind of visual you are making (paths are relative to this file's folder),
then follow it together with the rules below:

- `references/interactive.md`: demos, simulations, explainers with sliders, step-throughs,
  calculators, animations.
- `references/diagram.md`: flowcharts, architecture, sequences, state machines, timelines.
- `references/chart.md`: charts, dashboards, metrics, data tables.
- `references/mockup.md`: UI mockups, screens, cards, layouts.
- `references/choices.md`: letting the user pick between options, or answer with a click.

## Writing the page

- Save it in the folder named by `ORCA_CHAT_SCRATCH_DIR` (`printenv ORCA_CHAT_SCRATCH_DIR`; in
  PowerShell `$env:ORCA_CHAT_SCRATCH_DIR`). If it's unset or you can't write there, skip the visual.
  This folder belongs to this chat and is kept as long as the chat. Save files meant for the
  project in the workspace.
- One complete HTML file per visual, directly in that folder, under 512 KB, with a new file name
  each time (e.g. `latency-by-region-7c1e.html`): letters, digits, `.`, `_`, `-`, ending in `.html`.
  To change a visual, write a new file and show that one.
- Inline your styles, scripts and data. The page can't make network requests; use inline SVG or
  `data:` URLs for images. Libraries and fonts may load only from cdn.jsdelivr.net, unpkg.com,
  cdnjs.cloudflare.com, esm.sh, fonts.googleapis.com and fonts.gstatic.com, and only on desktop:
  on the phone nothing loads from a CDN. Prefer plain JavaScript, SVG and `<canvas>`, which work
  everywhere; if you do use a library, the page must still say something useful without it.
- `<audio>` and `<video>` elements can't load media here, even from `data:` URLs. To share a
  recording, save it as its own file in the `ORCA_CHAT_SCRATCH_DIR` folder (in the workspace only
  if the user wants it in the project) and give its path in your reply instead.
- Orca fits the frame to your content's height. Don't size anything to the viewport height
  (`100vh`, `height:100%` on `html`/`body`), don't use `position:fixed`, and don't make the page
  scroll inside itself. Don't paint a page background on `html` or `body`: Orca's matches the chat.
- The page is as wide as your reply, and its left edge lines up with your text. Don't add side
  padding, a max-width or centering to `html`, `body` or the outermost element, and don't wrap the
  page in an outer card or border.
- If a box needs its own background (a mock of a screen, a panel that must stand apart), give it at
  least 16px of padding and `var(--radius)` corners.

## Looking native

- Colours come only from Orca's theme variables, so the page follows light and dark mode live:
  `--background`, `--foreground`, `--card`, `--card-foreground`, `--popover`,
  `--popover-foreground`, `--primary`, `--primary-foreground`, `--secondary`,
  `--secondary-foreground`, `--muted`, `--muted-foreground`, `--accent`, `--accent-foreground`,
  `--destructive`, `--destructive-foreground`, `--border`, `--input`, `--ring`, `--radius`,
  `--font-sans`, `--font-mono`, and `--chart-1` through `--chart-5` for data series. Pair hover
  `--accent` with `--accent-foreground`. Don't hardcode text or surface colours.
- Make the saved HTML readable in an ordinary browser too: use paired fallback values such as
  `background:var(--card,#fff);color:var(--foreground,#171717)` for every theme-token use.
  Scripts reading colours need a fallback too: `getComputedStyle(document.documentElement)
  .getPropertyValue('--chart-1').trim() || '#2563eb'`, and should read them again when the
  `dark` class on `<html>` changes (a `MutationObserver` on its `class` attribute). Never
  redefine Orca's tokens on `:root`: those declarations would override the viewer's live theme.
  Use separate names for local colours, and scope a fixed palette to its mockup.
- Bare `button`, `input`, `select`, `textarea`, range sliders, checkboxes and radios already look
  like Orca's controls, with focus rings. Write them without styling unless you need something
  different; your own CSS always wins.
- Text is 14px `--font-sans`; use 12px and `--muted-foreground` for labels and captions, nothing
  smaller than 11px. Two weights: 400 and 500 (600 for at most a heading). Sentence case. No
  emoji as icons; use inline SVG.
- Flat surfaces: 1px `--border` lines, `calc(var(--radius) * .8)` corners, no gradients, glows
  or heavy shadows.

## Desktop and phone

The same page shows in the desktop chat (about 360 to 900px wide) and in the phone's chat (about
320 to 430px wide, with a full-screen view). Build it to work at both:

- Lay out with flex/grid that wraps (`repeat(auto-fit,minmax(140px,1fr))`, `minmax(0,1fr)`), and
  SVGs with a `viewBox` and `width="100%"` so they scale down.
- Under `@media (pointer:coarse)` make tap targets at least 40px tall; never rely on hover alone
  to reveal anything.
- On the phone CDN libraries don't load (see above), so the visual must work without them.

## Clicks that ask you something: `sendPrompt`

The page has a global `sendPrompt(text)`. Calling it from a click or key press sends `text` to
you as the user's next message, shown in the chat exactly as written. Use it when the user's next
step needs you to think or act, for example "Explain the retry step in more detail", "Go with
option B". Do everything else (filtering, toggling, recalculating, stepping) in the page's own
JavaScript, without a message.

- Call it directly inside the click or key handler, once per click; not from a timer, an
  animation frame or page load. Orca refuses calls that don't come from that press, calls within
  5 seconds of the last one, text over 4000 characters and text starting with `/`.
- Write the text as the user would say it, complete on its own: include what they picked or
  set ("Show the breakdown for Q3 2025 in EMEA"), not "this one".
- It returns a promise; on refusal it rejects with an `Error` whose message says why. Show that
  message next to the control, and disable the control while the promise is pending.
- Mark buttons that send a message with a trailing `↗`.
- `sendPrompt` exists only inside Orca's chat. Show controls that use it only when
  `typeof sendPrompt === 'function'`, so the file still works in an ordinary browser.
- Links (`<a href="https://…">`) open in the user's browser on click. `openLink(url)` does the
  same from a script, also only from a click.

## Motion and keyboard

- Respect reduced motion: when `matchMedia('(prefers-reduced-motion: reduce)').matches`, show the
  end state or step through on demand instead of animating. Orca already shortens CSS animations
  and transitions for those users; your `requestAnimationFrame` and timer loops are yours to stop.
- Pause animation loops while the page is hidden (`document.visibilityState`) or scrolled out of
  view (an `IntersectionObserver` on the canvas).
- Every control works by keyboard: use real `button`/`input` elements (not clickable `div`s),
  give icon-only buttons an `aria-label`, and label inputs. Arrow keys belong to a focused slider.

## Showing it

After the file exists, put this on its own line in your reply, outside any code block:

::orca-visual{file="latency-by-region-7c1e.html" title="Latency by region"}

`file` is the bare file name, never a path; `title` is optional. At most 8 per reply.
