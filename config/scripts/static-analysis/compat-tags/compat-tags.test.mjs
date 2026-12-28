import { expect, it } from 'vitest'
import { isDue, readCompatTags } from './compat-tags.mjs'

// "Due" tells people which code they may delete, so a tag it misreads costs users their older hosts or data.
it('calls a name due only when every condition its tags state is met', () => {
  const source = `
// COMPAT(host-met): a; remove once hosts before v1.4.100 are refused.
// COMPAT(host-later-part): a; remove once hosts before v1.4.100 are refused.
// COMPAT(host-later-part): b; remove once hosts before v1.4.300 are refused.
// COMPAT(host-and-phone): a; remove once hosts before v1.4.100 are refused and phones send c.
// COMPAT(host-only-named): hosts before v1.4.100 lacked this; remove once phones send c.
// COMPAT(date-met): a; revisit 2026-12-01.
// COMPAT(date-later-part): a; revisit 2026-12-01.
// COMPAT(date-later-part): b; revisit 2027-12-01.
// COMPAT(date-and-phone): a; remove after 2026-12-01 once phones send c.
// COMPAT(date-first): a; revisit 2026-12-01; drop with the old folder.
// COMPAT(date-impossible): a; remove after 2026-11-31.
// COMPAT(date-today): a; remove after 2026-12-27.
// COMPAT(two-sentences): a; remove once hosts before v1.4.100 are refused.
// Delete it one release after the old path is gone.
// COMPAT(says-nothing): the entry is removed after close and never removed when asleep.
`
  const tags = [...readCompatTags(new Map([['a.ts', source]])).values()]
  const due = tags.filter((tag) => isDue(tag, 'v1.4.200', '2026-12-27')).map(({ name }) => name)

  expect(due).toEqual(['host-met', 'date-met'])
  expect(tags.filter(({ conditions }) => conditions.size === 0).map(({ name }) => name)).toEqual([
    'says-nothing'
  ])
})
