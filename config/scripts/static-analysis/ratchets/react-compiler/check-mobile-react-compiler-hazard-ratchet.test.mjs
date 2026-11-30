import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectMobileReactCompilerHazards } from './check-mobile-react-compiler-hazard-ratchet.mjs'

const CHILD = `import { useState } from 'react'
import { View } from 'react-native'
export function Child() {
  useState(0)
  return <View />
}
`

let root = null

// The ratchet reads tracked files only, so each case is a throwaway git repo.
function hazards(files) {
  root = mkdtempSync(path.join(tmpdir(), 'compiler-hazards-'))
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), text)
  }
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '.'], { cwd: root })
  return Object.fromEntries(collectMobileReactCompilerHazards(root))
}

afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = null
  }
})

describe('mobile React Compiler hazards', () => {
  it('counts a component called during render under an import alias', () => {
    expect(
      hazards({
        'mobile/src/child.tsx': CHILD,
        'mobile/src/parent.tsx': `import { Child as Renamed } from './child'
export function Parent() {
  return Renamed()
}
`
      })
    ).toEqual({ 'mobile/src/parent.tsx': 1 })
  })

  it('counts a helper from another module that calls a component, called during render', () => {
    expect(
      hazards({
        'mobile/src/child.tsx': CHILD,
        'mobile/src/render-child.tsx': `import { Child } from './child'
export function renderChild() {
  return Child()
}
`,
        'mobile/src/parent.tsx': `import { View } from 'react-native'
import { renderChild } from './render-child'
export function Parent() {
  return <View>{renderChild()}</View>
}
`
      })
    ).toEqual({ 'mobile/src/parent.tsx': 1 })
  })

  it('counts a hook argument written during render, not in a callback, a ref or a copy', () => {
    expect(
      hazards({
        'mobile/src/stage.ts': `import { useCallback } from 'react'
export function useStage(model: { ready?: boolean; ref: { current: number } }) {
  model.ready = true
  model.ref.current = 1
  const reset = useCallback(() => {
    model.ready = false
  }, [model])
  return { ...model, reset }
}
`
      })
    ).toEqual({ 'mobile/src/stage.ts': 1 })
  })
})
