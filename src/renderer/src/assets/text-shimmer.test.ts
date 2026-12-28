import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from 'tailwindcss'
import { expect, it } from 'vitest'

// Tailwind drops keyframes it thinks are unused, which leaves the shimmer standing still without any error.
it('keeps the keyframes of every shimmer animation in the built CSS', async () => {
  const source = readFileSync(join(import.meta.dirname, 'text-shimmer.css'), 'utf8')
  const css = (await compile(`@tailwind utilities;${source}`)).build(['shimmer'])
  const used = [...css.matchAll(/animation(?:-name)?:\s*(tw-[\w-]+)/g)].map((match) => match[1])
  expect(used).toEqual(['tw-shimmer', 'tw-shimmer-fade'])
  for (const name of used) {
    expect(css).toContain(`@keyframes ${name} {`)
  }
})
