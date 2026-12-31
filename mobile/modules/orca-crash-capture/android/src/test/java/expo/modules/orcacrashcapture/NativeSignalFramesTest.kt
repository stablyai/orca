package expo.modules.orcacrashcapture

import com.google.protobuf.CodedOutputStream
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Test

class NativeSignalFramesTest {
  @Test
  fun `a signal report excludes memory paths and frames from other threads`() {
    val trace = message {
      writeEnum(1, 1)
      writeUInt32(6, 42)
      writeString(14, "private abort message")
      writeByteArray(16, thread(15, "/data/app/private/libreactnative.so"))
      writeByteArray(16, thread(42, "/data/app/private/base.apk!lib/arm64-v8a/libhermesvm.so"))
    }

    assertEquals("native: #0 libhermesvm.so 0x1234 (arm64)", nativeSignalFrames(trace.inputStream(), 40))
  }

  @Test
  fun `a trailing memory dump over the read limit preserves complete frames`() {
    val trace = message {
      writeUInt32(6, 42)
      writeByteArray(16, thread(42, "libappmodules.so", ByteArray(300 * 1024)))
    }

    assertEquals("native: #0 libappmodules.so 0x1234 (arm)", nativeSignalFrames(trace.inputStream(), 40))
  }

  private fun thread(id: Int, path: String, memory: ByteArray = "private memory".toByteArray()) = message {
    writeUInt32(1, id)
    writeByteArray(2, message {
      writeUInt32(1, id)
      writeString(2, "private thread name")
      writeByteArray(4, frame(path))
      writeByteArray(4, frame("/data/private/customer.so"))
      writeByteArray(4, frame("/system/lib64/libc.so"))
      writeByteArray(5, message { writeByteArray(4, memory) })
    })
  }

  private fun frame(path: String) = message {
    writeUInt64(1, 0x1234)
    writeUInt64(2, 0x7f12345678)
    writeString(4, "private function")
    writeString(6, path)
  }

  private fun message(write: CodedOutputStream.() -> Unit): ByteArray {
    val bytes = ByteArrayOutputStream()
    CodedOutputStream.newInstance(bytes).apply(write).flush()
    return bytes.toByteArray()
  }
}
