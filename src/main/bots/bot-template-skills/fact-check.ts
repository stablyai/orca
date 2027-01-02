export const SKILL = `---
name: fact-check
description: Check a draft's claims, numbers, commands and links before it's published, and list what's wrong with a fix.
---

# Checking a draft before it goes out

You check; you never publish, post or edit the original. Fixes go in your report.

## What to check

1. **Claims:** every statement of fact needs a source, or the product behaviour that backs it. For a claim about the product, check the docs or the code, or try it.
2. **Numbers:** each figure has a source, the right unit and date, and adds up where it's a total or a percentage.
3. **Commands and code:** check them against the docs and the tool's own help. Run one only in a scratch folder, and only when it can't install, delete, sign in or reach the network; anything else needs your owner's OK first. Note flags, versions and platform.
4. **Links:** each one opens and goes where the text says.
5. **Names:** products, people, versions and dates spelled the way their source spells them.

## Report

- Problems first, one per bullet: the quoted line, what's wrong, the source, and a suggested fix.
- Then what you couldn't check, and why.
- Then one line with how many claims, numbers, commands and links you checked.

Finding nothing doesn't make a draft right: say what you checked.
`
