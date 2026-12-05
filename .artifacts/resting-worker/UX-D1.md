# UX-D1 verdict (UX Designer, Opus 5.5 medium, agy-out routing), on 29f6455d7f75ba9e901f709ac4f19675da361a46

Source: msg_21b4134a33f1, which answers msg_1e602de866a5. To be folded into section 2.1(e) of the next design revision.

- **Show the hint.** Keeping only the last label makes a resting worker look identical to a live one.
- **Wording.** Use "Sleeping", not "Resting". It matches the existing vocabulary. Leave "mail" out of the visible text.
- **Placement.** Use an inline muted suffix on the same line, dot-separated: "Waiting on coordinator · Sleeping".
  - Do not add a second line, and do not make the hint tooltip-only.
  - At narrow widths, truncate the prior label with an ellipsis first, and always keep "Sleeping" whole.
  - With no prior label, show just "Sleeping", not "Idle · Sleeping".
- **Tooltip.** "Paused after inactivity. Wakes when messaged or given a task."
- **Net new copy:** "Sleeping" (one word) and the tooltip string. Both are i18n keys.
- **Private comparables.**
  - Devin labels this "suspended" with the reason "inactivity", and a message resumes it.
  - Slack "snoozed" and idle presence dots are label-light.
  - None of them puts the wake condition in the visible label, which supports keeping it in the tooltip.
