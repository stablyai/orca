// Keep staged process records intact until canonical readiness publication succeeds (#59592).
export const ORCAD_WINDOWS_READINESS_PROMOTE_FUNCTION = `function promoteStagedReadiness(buffer, targetReadiness, stagedProc, targetProc) {
  const hasStagedProc = Boolean(stagedProc && targetProc && fs.existsSync(stagedProc))
  if (stagedProc && targetProc && !hasStagedProc && !fs.existsSync(targetProc)) {
    throw new Error('missing staged process record')
  }
  let hadPrevProc = false
  let prevProc = null
  if (hasStagedProc) {
    try {
      prevProc = fs.readFileSync(targetProc)
      hadPrevProc = true
    } catch (error) {
      if (error.code !== 'ENOENT') hadPrevProc = true
    }
  }
  const procTmp = hasStagedProc ? targetProc + '.tmp.' + process.pid : null
  if (hasStagedProc) {
    try {
      fs.writeFileSync(procTmp, fs.readFileSync(stagedProc))
      renameWithRetry(procTmp, targetProc)
    } catch (error) {
      try { fs.unlinkSync(procTmp) } catch {}
      throw error
    }
  }
  const tmp = targetReadiness + '.tmp.' + process.pid
  try {
    fs.writeFileSync(tmp, buffer)
    renameWithRetry(tmp, targetReadiness)
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch {}
    if (hasStagedProc) {
      if (prevProc !== null) {
        try {
          fs.writeFileSync(procTmp, prevProc)
          renameWithRetry(procTmp, targetProc)
        } catch {
          try { fs.unlinkSync(procTmp) } catch {}
        }
      } else if (!hadPrevProc) {
        try { fs.unlinkSync(targetProc) } catch {}
      }
    }
    throw error
  }
  if (hasStagedProc) {
    try { fs.unlinkSync(stagedProc) } catch {}
  }
}`
