import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const runtime = readFileSync('native/computer-use-windows/runtime.ps1', 'utf8')

function body(name: string): string {
  return runtime.split(`function ${name}(`)[1]?.split('\n}')[0] ?? ''
}

describe('Windows dialog control contracts', () => {
  it('limits foreign control handles to live dialogs owned by the selected window', () => {
    const guard = body('Assert-OrcaWindowOwner')
    expect(guard).toContain('::ControlProcessId($Handle, $Process.Id, $Process.TargetWindow)')
    expect(guard).toMatch(/\$owner -eq 0\) \{\s+throw "stale element/)
    const owner = runtime.split('uint ControlProcessId(')[1]?.split('\n    }')[0] ?? ''
    expect(owner).toMatch(/!IsWindow\(hwnd\) \|\| GetWindowThreadProcessId.*== 0\) \{ return 0;/)
    expect(owner).toContain('if (owner == (uint)processId) { return owner; }')
    expect(owner).toContain('GetAncestor(hwnd, rootAncestor)')
    expect(owner).toContain('GetAncestor(dialog, rootOwner) != target ||')
    expect(owner).toContain('!IsTargetWindow(target, processId) ||')
    expect(owner).toContain('!IsTargetWindow(dialog, (int)owner)) { return 0; }')
    expect(owner).toContain('className.ToString() == "#32770" ? owner : 0')
  })

  it('only falls back to the direct edit for a combo without a value pattern', () => {
    const write = body('Set-OrcaElementValue')
    expect(write).toMatch(/\$null -eq \$pattern -and .*ControlType -eq .*::ComboBox/)
    expect(write).toContain('::ControlTypeProperty, [Windows.Automation.ControlType]::Edit')
    expect(write).toMatch(/::Children, \$condition\).*Set-OrcaNativeEditValue \$child/s)
  })

  it('exposes SplitButton as a button with a primary press and a separate menu', () => {
    const record = body('New-OrcaElementRecord')
    expect(record).toContain('if ($controlType -eq "ControlType.SplitButton") { "button" }')
    expect(record).toMatch(/Test-OrcaNativeSplitButton.*\$actions \+= "Invoke"/s)
    expect(body('Render-OrcaTree')).toMatch(/ControlType\.SplitButton.*\n.*Primary Action: Invoke/)
    expect(body('Get-OrcaActions')).toContain('Get-OrcaExpandCollapseActions $Element')
    const press = body('Invoke-OrcaPrimaryAction')
    expect(press).toMatch(/\$instance\.Invoke\(\).*Invoke-OrcaNativeSplitButton/s)
    const fallback = body('Invoke-OrcaNativeSplitButton')
    expect(fallback).toMatch(/Assert-OrcaWindowOwner.*::SendControlMessage/s)
  })
})
