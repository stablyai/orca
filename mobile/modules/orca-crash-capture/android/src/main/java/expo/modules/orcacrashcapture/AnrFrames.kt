package expo.modules.orcacrashcapture

private val directories = Regex("""/\S*/""")
private val nativeFrame = Regex("""^#([0-9]{2,3})\s+pc\s+([0-9a-fA-F]{1,16})\s+(\S+)""")
private val managedMapping = Regex(
  """\S+\.(?:jar|apk|dex|vdex|odex|oat)|<anonymous:[a-fA-F0-9]+>|""" +
    """\[anon(?:_shmem)?:dalvik-jit-code-cache\]|/memfd:jit-(?:zygote-)?cache"""
)
private val managedMethod = Regex(
  """\(([a-zA-Z_$][\w$.-]{0,239}(?:\.<(?:cl)?init>)?)(?:\+[0-9]+)?\)(?: \(BuildId: [0-9a-fA-F]+\))?$"""
)

// If ART can't dump Java threads, debuggerd identifies the main thread by its Linux TID.
internal fun anrMainThreadFrames(lines: Sequence<String>, pid: Int, maxFrames: Int): String {
  val frames = mutableListOf<String>()
  var abi = ""
  var managed = false
  var native = false
  for (line in lines) {
    if (frames.size >= maxFrames) break
    if (pid > 0 && line.startsWith("----- pid ") && !line.startsWith("----- pid $pid ")) break
    if (line.isBlank() || line.startsWith('"')) {
      if (frames.isNotEmpty()) break
      managed = line.startsWith("\"main\" ") && !line.startsWith("\"main\" sysTid=")
      native = pid > 0 && line.startsWith('"') && line.endsWith("\" sysTid=$pid")
    } else if (line.startsWith("ABI: ")) {
      abi = nativeArchitectures.firstOrNull { line == "ABI: '$it'" }?.let { " ($it)" }.orEmpty()
    } else if (managed) {
      val text = line.trim()
      if (text.startsWith("at ") || text.startsWith("native: ")) frames.add(text.replace(directories, ""))
    } else if (native) {
      debuggerdFrame(line.trim(), abi)?.let { frames.add(it) }
    }
  }
  return frames.joinToString("\n")
}

private fun debuggerdFrame(line: String, abi: String): String? {
  val (index, offset, path) = nativeFrame.find(line)?.destructured ?: return null
  val pc = offset.toLongOrNull(16) ?: return null
  nativeAppFrame(path, pc)?.let { return "native: #$index $it$abi" }

  // A managed callback can appear in a dex file, an anonymous mapping or the JIT code cache.
  if (!managedMapping.matches(path)) return null
  val name = managedMethod.find(line)?.groupValues?.get(1) ?: return null
  return if ('.' in name) "at $name" else null
}
