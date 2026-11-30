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
export default () => {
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
  it('counts a component called during render under an alias, a default or a namespace import', () => {
    expect(
      hazards({
        'mobile/src/child.tsx': CHILD,
        'mobile/src/parent.tsx': `import { View } from 'react-native'
import Anonymous, { Child as Renamed } from './child'
import * as Children from './child'
export function Parent() {
  return (
    <View>
      {Renamed()}
      {Anonymous()}
      {Children.Child()}
    </View>
  )
}
`
      })
    ).toEqual({ 'mobile/src/parent.tsx': 3 })
  })

  it('counts helpers that call a component during render, here, imported or re-exported, not factories', () => {
    expect(
      hazards({
        'mobile/src/child.tsx': CHILD,
        'mobile/src/render-child.tsx': `import { Child } from './child'
function renderChild() {
  return Child()
}
function Options() {
  return { dense: true }
}
export function options() {
  return Options()
}
export { renderChild }
`,
        'mobile/src/helpers.ts': `export { renderChild, options } from './render-child'
`,
        'mobile/src/parent.tsx': `import { View } from 'react-native'
import { Child } from './child'
import { options, renderChild } from './helpers'
function renderHere() {
  return [1].map(() => Child())
}
export function Parent() {
  options()
  return (
    <View>
      {renderChild()}
      {renderHere()}
    </View>
  )
}
`
      })
    ).toEqual({ 'mobile/src/parent.tsx': 2 })
  })

  it('counts writes into a hook argument during render, not refs, copies, locals or callbacks', () => {
    expect(
      hazards({
        'mobile/src/stage.ts': `import { useCallback } from 'react'
type Model = { ready?: boolean; count: number; flags: number; extra?: string; ref: { current: number } }
export function useStage(model: Model, shared: { value: number }, { ...copy }: Model) {
  model.ready = true
  model!.count++
  ;(model as Model).flags |= 1
  delete model.extra
  model.ref.current = 1
  model.ref['current'] = 2
  shared.value = 3
  copy.count = 4
  {
    const model: Model = { count: 0, flags: 0, ref: { current: 0 } }
    model.ready = true
  }
  const reset = useCallback(() => {
    model.ready = false
  }, [model])
  return { ...model, reset }
}
`
      })
    ).toEqual({ 'mobile/src/stage.ts': 4 })
  })
})
