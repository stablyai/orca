import { useEffect, useRef, useState } from 'react'
import { editor } from 'monaco-editor'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ScriptDebugApi } from '../../../../../shared/editor/script-debug'
import { ScriptDebugger } from './ScriptDebugger'

const file = '/demo/main.js'
const worktreeId = 'demo::/demo'

function Example() {
  const host = useRef<HTMLDivElement>(null)
  const [instance, setInstance] = useState<editor.IStandaloneCodeEditor | null>(null)
  useEffect(() => {
    const code = editor.create(host.current!, {
      value:
        'function total(price) {\n  const tax = 2\n  return price + tax\n}\n\nconsole.log(total(40))',
      minimap: { enabled: false },
      theme: document.documentElement.classList.contains('dark') ? 'vs-dark' : 'vs'
    })
    code.setPosition({ lineNumber: 3, column: 3 })
    setInstance(code)
    return () => code.dispose()
  }, [])
  return (
    <>
      <div ref={host} className="h-40" />
      {instance && (
        <ScriptDebugger
          instance={instance}
          fileId={file}
          file={file}
          relativePath="main.js"
          worktreeId={worktreeId}
        />
      )}
    </>
  )
}

const example = defineFixture({
  width: 780,
  store: {
    openFiles: [
      {
        id: file,
        filePath: file,
        worktreeId,
        relativePath: 'main.js',
        language: 'javascript',
        isDirty: false,
        mode: 'edit'
      }
    ]
  },
  setup() {
    let notify: Parameters<ScriptDebugApi['listen']>[0]
    window.api.scriptDebug = {
      listen(callback) {
        notify = callback
        return () => {}
      },
      async start({ id }) {
        notify(id, {
          type: 'pause',
          data: {
            stack: [
              { file, line: 3, name: 'total' },
              { file, line: 6, name: '<module>' }
            ],
            variables: ['price = 40', 'tax = 2']
          }
        })
      },
      async control(id) {
        notify(id, { type: 'exit', code: 0 })
      }
    }
  },
  render: () => <Example />
})

export const settings = defineFixture({
  ...example,
  interact(frame) {
    frame.querySelector('.lucide-bug')?.closest('button')?.click()
  }
})

export const paused = defineFixture({
  ...example,
  async interact(frame) {
    for (const icon of ['lucide-bug', 'lucide-circle-dot', 'lucide-bug']) {
      const buttons = frame.querySelectorAll(`.${icon}`)
      Array.from(buttons).at(-1)?.closest('button')?.click()
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
  }
})
