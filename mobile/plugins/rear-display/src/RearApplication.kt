package dev.orca.app.rear

import android.app.Application
import android.content.Context
import android.content.SharedPreferences
import android.os.Build

abstract class RearApplication : Application() {
  // Expo SecureStore holds Android's process-local preferences even after a JS cache eviction.
  // The front app commits first, then signals a pairing change via a file. This flag only asks
  // Android to recheck the backing file on the subsequent read. It never coordinates writes.
  @Suppress("DEPRECATION")
  override fun getSharedPreferences(name: String?, mode: Int): SharedPreferences {
    val recheck = name == "SecureStore" && Build.VERSION.SDK_INT >= 28 &&
      getProcessName() == "${BuildConfig.APPLICATION_ID}:rear"
    return super.getSharedPreferences(name, if (recheck) mode or Context.MODE_MULTI_PROCESS else mode)
  }
}
