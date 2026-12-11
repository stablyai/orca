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
  it('counts a component called during render under an alias, a default, a namespace or an @/ import', () => {
    expect(
      hazards({
        'mobile/src/child.tsx': CHILD,
        'mobile/src/render-label.tsx': `import { Text } from 'react-native'
export default function renderLabel() {
  return <Text />
}
`,
        'mobile/src/parent.tsx': `import { View } from 'react-native'
import Label from './render-label'
import Anonymous, { Child as Renamed } from './child'
import * as Children from './child'
import { Child } from '@/child'
export const Wrapper = () => Child()
export function Parent() {
  return (
    <View>
      {Renamed()}
      {Label()}
      {Anonymous()}
      {Children.Child()}
    </View>
  )
}
`
      })
    ).toEqual({ 'mobile/src/parent.tsx': 5 })
  })

  it('counts hooks the compiler caches after the first render, not hooks in their own statements', () => {
    expect(
      hazards({
        'mobile/src/cached.ts': `import { useEffect, useRef } from 'react'
export function useCached(state: string) {
  const [seenRef, countRef] = [useRef(state), useRef(0)]
  useEffect(() => {
    seenRef.current = state
    countRef.current += 1
  }, [state])
}
`,
        'mobile/src/separate.ts': `import { useEffect, useRef } from 'react'
export function useSeparate(state: string) {
  const seenRef = useRef(state)
  const countRef = useRef(0)
  useEffect(() => {
    seenRef.current = state
    countRef.current += 1
  }, [state])
}
`
      })
    ).toEqual({ 'mobile/src/cached.ts': 2 })
  })

  it('counts helpers that call a component during render, here, imported or re-exported, not factories', () => {
    expect(
      hazards({
        'mobile/src/child.tsx': CHILD,
        'mobile/src/options.tsx': `import { View } from 'react-native'
export function Options() {
  return <View />
}
`,
        'mobile/src/render-child.tsx': `import { Child } from './child'
import * as Children from './child'
import { View } from 'react-native'
function renderChild() {
  return Child()
}
export function renderFromNamespace() {
  return Children.Child()
}
export function renderLater() {
  setTimeout(() => Child(), 100)
  return null
}
function Options() {
  return { dense: true }
}
export function options() {
  return Options()
}
export function makeRow() {
  return () => <View />
}
export { renderChild }
`,
        'mobile/src/helpers.ts': `export { renderChild, options } from './render-child'
`,
        'mobile/src/parent.tsx': `import { View } from 'react-native'
import { Child } from './child'
import { options, renderChild } from './helpers'
import { makeRow, renderFromNamespace, renderLater } from './render-child'
function renderHere() {
  return [1].map(() => Child())
}
export function Parent() {
  options()
  renderLater()
  makeRow()
  return (
    <View>
      {renderChild()}
      {renderHere()}
      {renderFromNamespace()}
    </View>
  )
}
`
      })
    ).toEqual({ 'mobile/src/parent.tsx': 3 })
  })

  it('counts writes into a hook argument during render, not refs, copies, locals or callbacks', () => {
    expect(
      hazards({
        'mobile/src/writes.ts': `type Model = {
  ready?: boolean
  count: number
  flags: number
  extra?: string
  options: { enabled?: boolean }
}
export function useWrites(model: Model) {
  model.ready = true
  Object.assign(model.options, { enabled: true })
  model!.count++
  ;(model as Model).flags |= 1
  delete model.extra
  return model
}
`,
        'mobile/src/label.tsx': `import { Text } from 'react-native'
export function Label(props: { value: string }) {
  props.value = 'changed'
  return <Text />
}
`,
        'mobile/src/title.tsx': `import { useState } from 'react'
import { View } from 'react-native'
export function Title(props: { title: string }) {
  useState(0)
  props.title = 'changed'
  ;(() => {
    props.title = 'again'
  })()
  return null
}
export function Outer() {
  function Inner(props: { title: string }) {
    useState(0)
    props.title = 'nested'
    return null
  }
  return <View>{String(Inner)}</View>
}
`,
        'mobile/src/default-title.ts': `import { useState } from 'react'
export default ((props: { title: string }) => {
  useState(0)
  props.title = 'changed'
  return null
})
`,
        'mobile/src/not-writes.ts': `import { useCallback, useEffect } from 'react'
type Model = { ready?: boolean; count: number; ref: { current: number } }
export function useNotWrites(
  model: Model,
  shared: { value: number },
  ref: { current: { count: number } },
  { ...copy }: Model,
  ...args: number[]
) {
  ref.current.count = 1
  args[0] = 1
  model.ref.current = 1
  model.ref['current'] = 2
  shared.value = 3
  copy.count = 4
  {
    const model: Model = { count: 0, ref: { current: 0 } }
    model.ready = true
  }
  useEffect(() => {
    Object.assign(model as Model, { ready: true })
  }, [model])
  return useCallback(() => {
    model.ready = false
  }, [model])
}
`
      })
    ).toEqual({
      'mobile/src/writes.ts': 5,
      'mobile/src/label.tsx': 1,
      'mobile/src/title.tsx': 3,
      'mobile/src/default-title.ts': 1
    })
  })
})
