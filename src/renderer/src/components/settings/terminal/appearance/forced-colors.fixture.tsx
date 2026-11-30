import { useEffect, useRef } from 'react'
import { monaco } from '@/lib/editor/monaco/monaco-setup'
import { useMonacoTheme } from '@/lib/editor/appearance/use-monaco-theme'
import { useAppStore } from '@/store'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { TerminalSettingsPreview } from './TerminalSettingsPreview'

const SAMPLE = `// Forced colors sample
export function greet(name: string): string {
  const count = 42
  return \`Hello, \${name} #\${count}\`
}
`

function MonacoSample(): React.JSX.Element {
  const theme = useMonacoTheme()
  const host = useRef<HTMLDivElement | null>(null)
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  useEffect(() => {
    if (!host.current) {
      return
    }
    const model = monaco.editor.createModel(SAMPLE, 'typescript')
    editor.current = monaco.editor.create(host.current, {
      model,
      minimap: { enabled: false },
      automaticLayout: false,
      scrollBeyondLastLine: false
    })
    editor.current.setSelection(new monaco.Selection(2, 17, 2, 22))
    return () => {
      editor.current?.dispose()
      model.dispose()
    }
  }, [])
  useEffect(() => {
    monaco.editor.setTheme(theme)
  }, [theme])
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">Monaco theme: {theme}</span>
      <div ref={host} style={{ width: 520, height: 120 }} />
    </div>
  )
}

function ForcedColorsSurfaces(): React.JSX.Element | null {
  const settings = useAppStore((s) => s.settings)
  const systemPrefersDark = useSystemPrefersDark()
  if (!settings) {
    return null
  }
  return (
    <div className="flex flex-col gap-3 p-3">
      <MonacoSample />
      <TerminalSettingsPreview
        title="Terminal"
        settings={settings}
        systemPrefersDark={systemPrefersDark}
      />
    </div>
  )
}

export const surfaces = defineFixture({
  width: 560,
  render: () => <ForcedColorsSurfaces />
})
