import { runProcess } from '@orca/process-host'

const NOTCH_QUERY_TIMEOUT_MS = 1500

const MAC_NOTCH_JXA_SCRIPT = `
ObjC.import("AppKit");
const ss = $.NSScreen.screens;
const out = [];
for (let i = 0; i < ss.count; i++) {
  const s = ss.objectAtIndex(i);
  const f = s.frame;
  const ins = s.safeAreaInsets;
  const l = s.auxiliaryTopLeftArea;
  const r = s.auxiliaryTopRightArea;
  out.push({
    id: s.deviceDescription.objectForKey("NSScreenNumber").intValue,
    x: f.origin.x,
    w: f.size.width,
    h: f.size.height,
    top: ins.top,
    lx: l.origin.x,
    lw: l.size.width,
    rx: r.origin.x,
    rw: r.size.width
  });
}
JSON.stringify(out);
`.trim()

export async function runMacNotchProbe(): Promise<string | null> {
  try {
    const result = await runProcess({
      program: '/usr/bin/osascript',
      args: ['-l', 'JavaScript', '-e', MAC_NOTCH_JXA_SCRIPT],
      timeoutMs: NOTCH_QUERY_TIMEOUT_MS,
      maxOutputBytes: 64 * 1024,
      killOnOutputLimit: true
    })
    if (result.code !== 0 || result.timedOut || result.outputTruncated) {
      return null
    }
    const trimmed = result.stdout.trim()
    return trimmed === '' ? null : trimmed
  } catch {
    return null
  }
}
