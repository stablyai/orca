// Moves whenever a MermaidBlock mounts, unmounts or switches what it shows, so row measurers can skip DOM scans while it holds still.
let mermaidViewEpoch = 0

export function bumpMermaidViewEpoch(): void {
  mermaidViewEpoch += 1
}

export function readMermaidViewEpoch(): number {
  return mermaidViewEpoch
}
