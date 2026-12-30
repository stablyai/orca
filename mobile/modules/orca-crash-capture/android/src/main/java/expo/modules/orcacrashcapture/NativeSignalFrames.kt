package expo.modules.orcacrashcapture

import com.google.protobuf.CodedInputStream
import java.io.InputStream

// debuggerd/proto/tombstone.proto. Skip memory, registers, messages and absolute addresses.
private const val MAX_TRACE_BYTES = 256 * 1024
private const val MAX_LIBRARY_PATH_BYTES = 1024
private val architectures = listOf("arm", "arm64", "x86", "x86_64", "riscv64")
// Only libraries shipped with the app. Common Android abort frames would group unrelated signals.
private val libraries = setOf(
  "libappmodules.so", "libbarhopper_v3.so", "libc++_shared.so", "libdatastore_shared_counter.so",
  "libexpo-modules-core.so", "libexpo-modules-jsi.so", "libexpo-modules-v2.so",
  "libexpo-modules-worklets.so", "libfbjni.so", "libgesturehandler.so", "libgifimage.so",
  "libhermestooling.so", "libhermesvm.so", "libimage_processing_util_jni.so", "libimagepipeline.so",
  "libjsi.so", "liblibsodium.so", "libnative-filters.so", "libnative-imagetranscoder.so",
  "libreact_codegen_rngesturehandler_codegen.so", "libreact_codegen_rnscreens.so",
  "libreact_codegen_rnsvg.so", "libreact_codegen_safeareacontext.so",
  "libreactnative.so", "libreanimated.so", "librnscreens.so", "libsodium.so", "libstatic-webp.so",
  "libsurface_util_jni.so", "libworklets.so", "libzstd-kmp.so"
)

private fun varint(field: Int) = field shl 3
private fun delimited(field: Int) = (field shl 3) or 2

private inline fun CodedInputStream.message(read: () -> Unit) {
  val old = pushLimit(readRawVarint32())
  read()
  skipRawBytes(bytesUntilLimit)
  popLimit(old)
}

internal fun nativeSignalFrames(stream: InputStream, maxFrames: Int): String {
  val input = CodedInputStream.newInstance(stream)
  input.setSizeLimit(MAX_TRACE_BYTES)
  input.pushLimit(MAX_TRACE_BYTES)
  var architecture = 0
  var tid = 0
  while (true) {
    when (val tag = input.readTag()) {
      0 -> return ""
      varint(1) -> architecture = input.readEnum()
      varint(6) -> tid = input.readUInt32()
      delimited(16) -> input.message {
        val arch = architectures.getOrNull(architecture) ?: return ""
        input.threadEntry(tid, arch, maxFrames)?.let { return it }
      }
      else -> if (!input.skipField(tag)) return ""
    }
  }
}

// The threads map is keyed by thread ID. Ignore all but the one Android reported as crashing.
private fun CodedInputStream.threadEntry(tid: Int, arch: String, maxFrames: Int): String? {
  var key = 0
  while (true) {
    when (val tag = readTag()) {
      0 -> return null
      varint(1) -> key = readUInt32()
      delimited(2) -> {
        if (tid <= 0 || key != tid) return null
        message { return backtrace(arch, maxFrames) }
      }
      else -> if (!skipField(tag)) return null
    }
  }
}

private fun CodedInputStream.backtrace(arch: String, maxFrames: Int): String {
  val frames = mutableListOf<String>()
  var index = 0
  while (index < maxFrames) {
    when (val tag = readTag()) {
      0 -> break
      delimited(4) -> message {
        frame()?.let { frames.add("native: #$index $it ($arch)") }
        index++
      }
      else -> if (!skipField(tag)) return ""
    }
  }
  return frames.joinToString("\n")
}

private fun CodedInputStream.frame(): String? {
  var pc = -1L
  var library: String? = null
  while (true) {
    when (val tag = readTag()) {
      0 -> break
      varint(1) -> pc = readUInt64()
      delimited(6) -> message {
        if (bytesUntilLimit <= MAX_LIBRARY_PATH_BYTES) {
          val path = String(readRawBytes(bytesUntilLimit), Charsets.UTF_8)
          library = path.substringAfterLast('/').substringAfterLast('!').takeIf { it in libraries }
        }
      }
      else -> if (!skipField(tag)) return null
    }
  }
  if (library == null || pc !in 0..0x1FFFFFFFL) return null
  return "$library 0x${pc.toString(16)}"
}
