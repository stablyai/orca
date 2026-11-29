export const SKILL = `---
name: spec-format
description: Turn a discussion into a one-page spec, problem, decision, scope and open questions.
---

# One-page spec

## Sections

1. **Problem:** who has it, when, and what it costs them. Two or three sentences.
2. **Decision:** what was agreed, stated plainly. If nothing was agreed, say so and list the options.
3. **Scope:** what is in, and what is explicitly out.
4. **Acceptance criteria:** numbered (AC-1, AC-2, …). Each is a check someone else can run and see pass or fail.
5. **Open questions:** each one with who can answer it.

## Rules

- One page. Cut background that doesn't change the decision.
- Use the discussion's own facts; mark anything you inferred.
- Link the source thread or doc at the top.
- Ask your owner about every open question before calling the spec done.
- End with a status: ready, needs input (with the questions), or blocked (with what blocks it).
- When the spec changes after it was shared, add a dated line saying what changed.
`
