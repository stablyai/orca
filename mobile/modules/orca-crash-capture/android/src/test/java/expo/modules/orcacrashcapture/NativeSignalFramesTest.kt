package expo.modules.orcacrashcapture

import com.google.protobuf.CodedOutputStream
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Test

class NativeSignalFramesTest {
  @Test
  fun `native ANR fallback keeps only main thread offsets and managed methods`() {
    val trace = """
      ABI: 'arm64'
      "main" sysTid=142
          #00 pc 000000000000ffff  /data/app/private/libappmodules.so
      "truncated name" sysTid=42
          #00 pc 0000000000011234  /system/lib64/libc.so (sleep+5)
          #01 pc 00000000000016f1  /data/app/private/libappmodules.so (private+7)
          #02 pc 00000000000005e4  <anonymous:7f12345678> (dev.fixture.Job.onStopJob)
          #03 pc 00000000000011ff  [anon_shmem:dalvik-jit-code-cache] (offset 0x2000) (android.os.Looper.loop+5)
          #04 pc 0000000000001abc  /data/app/private/customer.so (private.method)
      "other" sysTid=43
          #00 pc 000000000000aaaa  /data/app/private/libhermesvm.so
    """.trimIndent()

    assertEquals(
      "native: #01 libappmodules.so 0x16f1 (arm64)\nat dev.fixture.Job.onStopJob\nat android.os.Looper.loop",
      anrMainThreadFrames(trace.lineSequence(), 42, 40)
    )
    assertEquals("", anrMainThreadFrames(trace.lineSequence(), 41, 40))
  }

  @Test
  fun `ANR frames keep managed constructors and Kotlin names without mapping details`() {
    val trace = """
      "fixture" sysTid=42
          #01 pc 1234  /memfd:jit-cache (deleted) (offset 0x2000) (dev.fixture.Job.onStopJob+5)
          #02 pc 1234  /memfd:jit-zygote-cache (deleted) (java.lang.String.<init>+1)
          #03 pc 1234  /data/app/private/oat/arm64/base.vdex (dev.fixture.Job.<clinit>)
          #04 pc 1234  /data/app/private/base.apk (dev.fixture.Job.run-Sx9i+5) (BuildId: abcd)
          #05 pc 1234  /memfd:jit-cache (deleted)
          #06 pc 1234  /memfd:jit-cache (offset 0x2000)
          #07 pc 1234  /data/app/private/oat/arm64/base.vdex (BuildId: abcd)
    """.trimIndent()

    assertEquals(
      "at dev.fixture.Job.onStopJob\nat java.lang.String.<init>\nat dev.fixture.Job.<clinit>\nat dev.fixture.Job.run-Sx9i",
      anrMainThreadFrames(trace.lineSequence(), 42, 40)
    )
  }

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
