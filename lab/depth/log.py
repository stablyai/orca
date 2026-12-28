# LAB: prints when each restore asked, got its turn and was done
import re,sys
p='src/main/daemon/providers/checkpointing/daemon-pty-buffer-snapshots.ts';s=open(p).read()
a="  async overlayDurableRestoreSnapshot(\n"; assert a in s
s=s.replace(a,"""  async overlayDurableRestoreSnapshot(
    sessionId: string,
    liveSnapshot: NonNullable<GetSnapshotResult['snapshot']>,
    scrollbackRows?: number
  ): Promise<NonNullable<GetSnapshotResult['snapshot']>> {
    const at = Date.now()
    const r = await this.overlayInner(sessionId, liveSnapshot, scrollbackRows)
    console.warn(`[overlay] ${sessionId.slice(-8)} asked ${at % 1000000} done +${Date.now() - at} deep ${r !== liveSnapshot}`)
    return r
  }

  private async overlayInner(
""",1)
if 'attachingRendererViewPtys.has(sessionId)' in s:
    s=s.replace("    if (!admitted) {","    console.warn(`[overlay] ${sessionId.slice(-8)} turn +${Math.round(performance.now() - startedAt)} shown ${attachingRendererViewPtys.has(sessionId)}`)\n    if (!admitted) {",1)
open(p,'w').write(s)
