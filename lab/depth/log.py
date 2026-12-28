# LAB: prints when each restore asked and was done; LAB_SLOW makes every rebuild slower
p='src/main/daemon/providers/checkpointing/daemon-pty-buffer-snapshots.ts';s=open(p).read()
a="  async overlayDurableRestoreSnapshot(\n"; assert a in s
s=s.replace(a,"""  async overlayDurableRestoreSnapshot(
    sessionId: string,
    liveSnapshot: NonNullable<GetSnapshotResult['snapshot']>,
    scrollbackRows?: number
  ): Promise<NonNullable<GetSnapshotResult['snapshot']>> {
    const at = Date.now(); const by = (new Error().stack ?? '').includes('getBufferSnapshot') ? 'read' : 'attach'
    const r = await this.overlayInner(sessionId, liveSnapshot, scrollbackRows)
    console.warn(`[overlay] ${by} ${sessionId.slice(-8)} asked ${at} done +${Date.now() - at} deep ${r !== liveSnapshot}`)
    return r
  }

  private async overlayInner(
""",1)
b="    // A writer can disappear while queued."; assert b in s
s=s.replace(b,"    if (process.env.LAB_SLOW) await new Promise((r) => setTimeout(r, +(process.env.LAB_SLOW ?? 0)))\n"+b,1)
open(p,'w').write(s)
