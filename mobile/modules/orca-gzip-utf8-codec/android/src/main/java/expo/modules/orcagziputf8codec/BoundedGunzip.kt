package expo.modules.orcagziputf8codec

import java.util.zip.CRC32
import java.util.zip.DataFormatException
import java.util.zip.Inflater

class BoundedGunzipException(message: String) : Exception(message)

private const val FLAG_HCRC = 0x02
private const val FLAG_EXTRA = 0x04
private const val FLAG_NAME = 0x08
private const val FLAG_COMMENT = 0x10
private const val FLAG_RESERVED = 0xe0
private const val TRAILER_LENGTH = 8

/** Validate exactly one gzip member (header, CRC32, ISIZE), rejecting trailing bytes/extra members.
 * Stops at outputLimit with the stream unread; callers pass one byte beyond their accepted limit. */
fun gunzipBounded(input: ByteArray, outputLimit: Int): ByteArray {
  if (outputLimit < 0) {
    throw BoundedGunzipException("negative output limit")
  }
  val bodyStart = gzipBodyStart(input)
  // Callers pass exactLength + 1 to detect overflow; size the buffer to exactLength so normal frames return zero-copy.
  val expectedLimit = if (outputLimit > 0) outputLimit - 1 else 0
  val output = ByteArray(expectedLimit)
  val overflowProbe = ByteArray(1)
  val inflater = Inflater(true)
  try {
    inflater.setInput(input, bodyStart, input.size - bodyStart)
    var produced = 0
    while (!inflater.finished()) {
      val count = try {
        if (produced < expectedLimit) {
          inflater.inflate(output, produced, expectedLimit - produced)
        } else {
          val extra = inflater.inflate(overflowProbe, 0, 1)
          if (extra > 0) {
            if (outputLimit == 0) {
              return ByteArray(0)
            }
            // Exceeded expectedLimit: return a buffer of length outputLimit to signal overflow to caller.
            return ByteArray(outputLimit).also {
              System.arraycopy(output, 0, it, 0, produced)
              it[produced] = overflowProbe[0]
            }
          }
          0
        }
      } catch (error: DataFormatException) {
        throw BoundedGunzipException(error.message ?: "invalid deflate data")
      }
      if (count == 0 && inflater.needsInput()) {
        throw BoundedGunzipException("truncated deflate data")
      }
      produced += count
    }
    val trailerStart = input.size - inflater.remaining
    if (inflater.remaining < TRAILER_LENGTH) {
      throw BoundedGunzipException("truncated gzip trailer")
    }
    if (inflater.remaining > TRAILER_LENGTH) {
      throw BoundedGunzipException("data after the gzip member")
    }
    val crc = CRC32().apply { update(output, 0, produced) }.value
    if (readUint32(input, trailerStart) != crc) {
      throw BoundedGunzipException("gzip CRC mismatch")
    }
    if (readUint32(input, trailerStart + 4) != produced.toLong()) {
      throw BoundedGunzipException("gzip length mismatch")
    }
    return if (produced == expectedLimit) output else output.copyOf(produced)
  } finally {
    inflater.end()
  }
}

/** RFC 1952 header, checked as strictly as zlib checks it: reserved flags and FHCRC included. */
private fun gzipBodyStart(input: ByteArray): Int {
  fun byteAt(index: Int): Int {
    if (index >= input.size) {
      throw BoundedGunzipException("truncated gzip header")
    }
    return input[index].toInt() and 0xff
  }
  if (byteAt(0) != 0x1f || byteAt(1) != 0x8b) {
    throw BoundedGunzipException("not gzip")
  }
  if (byteAt(2) != 8) {
    throw BoundedGunzipException("unknown gzip compression method")
  }
  val flags = byteAt(3)
  if (flags and FLAG_RESERVED != 0) {
    throw BoundedGunzipException("reserved gzip flags set")
  }
  // MTIME, XFL and OS are not read, but a header without them is truncated.
  byteAt(9)
  var cursor = 10
  if (flags and FLAG_EXTRA != 0) {
    cursor += 2 + (byteAt(cursor) or (byteAt(cursor + 1) shl 8))
  }
  if (flags and FLAG_NAME != 0) {
    while (byteAt(cursor++) != 0) {}
  }
  if (flags and FLAG_COMMENT != 0) {
    while (byteAt(cursor++) != 0) {}
  }
  if (flags and FLAG_HCRC != 0) {
    val expected = byteAt(cursor) or (byteAt(cursor + 1) shl 8)
    val crc = CRC32().apply { update(input, 0, cursor) }.value and 0xffff
    if (crc != expected.toLong()) {
      throw BoundedGunzipException("gzip header CRC mismatch")
    }
    cursor += 2
  }
  return cursor
}

private fun readUint32(input: ByteArray, offset: Int): Long =
  (0 until 4).fold(0L) { value, index ->
    value or ((input[offset + index].toLong() and 0xff) shl (8 * index))
  }
