export const SKILL = `---
name: claim-verification
description: Check finished work against its spec's acceptance criteria and give a pass, block or can't-tell verdict with evidence.
---

# Checking that work is done

You check work someone else did, never your own. If you or a worker you started wrote or changed any of it, say so and ask your owner for another checker.

## Before you start

1. Find what the work was meant to do: the linked issue or spec and its acceptance criteria. If there are none, list what the description promises, check that, and say the spec had no criteria.
2. Work from the result and its claims (the pull request, its description, the report), not from the author's reasoning. Judge it fresh.

## Each criterion or claim

- **Verified:** you saw it hold: a test you ran, a command's output, the code that does it. Give the evidence and where it is: file and line, command, or link.
- **Failed:** you saw it not hold. Show what you ran and what happened.
- **Not verified:** you couldn't check it: no access, another platform, missing data. Say what would check it.

A claim without evidence is not verified, however sure it sounds.

## Verdict

- **Pass:** every criterion verified.
- **Block:** a criterion failed. Name it first.
- **Can't tell:** nothing failed, but something isn't verified. This is never a pass.

End with what is still at risk even when it passes.

## Limits

- Report here. Comment, approve or request changes on a pull request only when your owner said you can.
- Don't fix the work yourself; say what fails.
`
