# Choices and quick answers

For letting the user pick between options you propose, rank them, or answer a small question
with a click instead of typing.

## When to use a page for this

- Plain questions with a few short answers don't need a visual: ask in your reply.
- Use a page when the options are easier to judge visually (side-by-side cards with trade-offs,
  previews of each option, a slider for a budget or threshold) or when the answer combines a few
  picks.

## Build it

- Each option is a card in a wrapping grid (`repeat(auto-fit,minmax(180px,1fr))`): a 14px
  weight-500 name, one line of summary, 2 to 4 short pros/cons, and a "Choose ↗" button. Mark a
  recommendation with a small "Recommended" label and a 2px `--primary` border on that card only.
- For an answer that combines several inputs (checkboxes, a slider, a select), collect them in
  the page and send once from a single "Send ↗" button, disabled until the answer is complete.
- The button calls `sendPrompt` with a complete sentence the user would write, naming the choice
  and anything they set: `sendPrompt('Go with Postgres, with read replicas in 2 regions.')`.
- After a successful send, show the choice as made (disable the buttons, mark the chosen card);
  on a rejection, show the error message next to the button and keep it usable.
- Where `sendPrompt` doesn't exist (`typeof sendPrompt !== 'function'`, for example when the file
  is opened in a browser), hide the buttons and say in one line to reply in the chat instead.
