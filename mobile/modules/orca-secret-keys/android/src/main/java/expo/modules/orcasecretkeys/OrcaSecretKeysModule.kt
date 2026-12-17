package expo.modules.orcasecretkeys

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val PREFS_NAME = "orca_secret_keys"
private const val KEY_ALIAS_PREFIX = "orca.secret-key."
private const val GCM_TAG_BITS = 128
private val ID_PATTERN = Regex("[A-Za-z0-9._-]{1,128}")

// AndroidX shares a prompt callback across the activity, including across module reloads.
private val activePrompt = AtomicReference<Promise?>(null)

private fun beginPrompt(promise: Promise): Boolean {
  if (activePrompt.compareAndSet(null, promise)) return true
  promise.reject("ERR_AUTH_CANCELLED", "Authentication already in progress", null)
  return false
}

private fun Promise.fail(code: String, message: String, cause: Throwable?) {
  if (activePrompt.compareAndSet(this, null)) reject(code, message, cause)
}

private fun Promise.complete(value: String?) {
  if (activePrompt.compareAndSet(this, null)) resolve(value)
}

// Each secret gets its own auth-bound Keystore key; only ciphertext + IV touch storage.
class OrcaSecretKeysModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OrcaSecretKeys")

    Function("canAuthenticate") {
      val context = appContext.reactContext ?: return@Function false
      BiometricManager.from(context).canAuthenticate(allowedAuthenticators()) ==
        BiometricManager.BIOMETRIC_SUCCESS
    }

    AsyncFunction("storeSecret") { id: String, value: String, promptTitle: String, promise: Promise ->
      if (!beginPrompt(promise)) return@AsyncFunction
      try {
        val alias = aliasFor(id)
        // Re-registering replaces any key left invalidated by an enrollment change.
        deleteEntry(id)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, createKey(alias))
        authenticate(promptTitle, cipher, promise) { unlocked ->
          val ciphertext = unlocked.doFinal(value.toByteArray(StandardCharsets.UTF_8))
          prefs().edit()
            .putString(id, Base64.encodeToString(ciphertext, Base64.NO_WRAP))
            .putString("$id.iv", Base64.encodeToString(unlocked.iv, Base64.NO_WRAP))
            .apply()
          promise.complete(null)
        }
      } catch (error: Exception) {
        promise.fail(errorCode(error), error.message ?: "Could not store the secret", error)
      }
    }

    AsyncFunction("readSecret") { id: String, promptTitle: String, destination: String, promise: Promise ->
      if (!beginPrompt(promise)) return@AsyncFunction
      try {
        aliasFor(id)
        val stored = prefs().getString(id, null)
        val iv = prefs().getString("$id.iv", null)
        if (stored == null || iv == null) {
          promise.fail("ERR_SECRET_MISSING", "This secret is no longer stored", null)
          return@AsyncFunction
        }
        val key = loadKey(aliasFor(id))
          ?: run {
            promise.fail("ERR_SECRET_INVALIDATED", "This secret can no longer be unlocked", null)
            return@AsyncFunction
          }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
          Cipher.DECRYPT_MODE,
          key,
          GCMParameterSpec(GCM_TAG_BITS, Base64.decode(iv, Base64.DEFAULT))
        )
        authenticate(promptTitle, cipher, promise, destination) { unlocked ->
          val plaintext = unlocked.doFinal(Base64.decode(stored, Base64.DEFAULT))
          promise.complete(String(plaintext, StandardCharsets.UTF_8))
        }
      } catch (error: Exception) {
        promise.fail(errorCode(error), error.message ?: "Could not read the secret", error)
      }
    }

    AsyncFunction("deleteSecret") { id: String, promise: Promise ->
      try {
        aliasFor(id)
        deleteEntry(id)
        promise.resolve(null)
      } catch (error: Exception) {
        promise.reject("ERR_SECRET_DELETE", error.message ?: "Could not delete the secret", error)
      }
    }
  }

  private fun prefs() =
    (appContext.reactContext ?: throw IllegalStateException("No Android context"))
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun aliasFor(id: String): String {
    require(ID_PATTERN.matches(id)) { "Invalid secret id" }
    return KEY_ALIAS_PREFIX + id
  }

  private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  private fun loadKey(alias: String): SecretKey? =
    (keyStore().getEntry(alias, null) as? KeyStore.SecretKeyEntry)?.secretKey

  private fun createKey(alias: String): SecretKey {
    val builder = KeyGenParameterSpec.Builder(
      alias,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .setUserAuthenticationRequired(true)
      // A new fingerprint/face must not unlock secrets registered before it existed.
      .setInvalidatedByBiometricEnrollment(true)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      builder.setUserAuthenticationParameters(
        0,
        KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL
      )
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
      builder.setUnlockedDeviceRequired(true)
    }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(builder.build())
    return generator.generateKey()
  }

  private fun deleteEntry(id: String) {
    prefs().edit().remove(id).remove("$id.iv").apply()
    val store = keyStore()
    val alias = aliasFor(id)
    if (store.containsAlias(alias)) {
      store.deleteEntry(alias)
    }
  }

  private fun allowedAuthenticators(): Int =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      BiometricManager.Authenticators.BIOMETRIC_STRONG or
        BiometricManager.Authenticators.DEVICE_CREDENTIAL
    } else {
      BiometricManager.Authenticators.BIOMETRIC_STRONG
    }

  private fun authenticate(
    promptTitle: String,
    cipher: Cipher,
    promise: Promise,
    destination: String? = null,
    onUnlocked: (Cipher) -> Unit
  ) {
    val activity = appContext.currentActivity as? FragmentActivity
      ?: run {
        promise.fail("ERR_AUTH_UNAVAILABLE", "Authentication is unavailable right now", null)
        return
      }
    val promptInfoBuilder = BiometricPrompt.PromptInfo.Builder()
      .setTitle(promptTitle)
      .setSubtitle(destination)
      .setAllowedAuthenticators(allowedAuthenticators())
      .setConfirmationRequired(false)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      // A negative button cannot coexist with the device-credential fallback.
      promptInfoBuilder.setNegativeButtonText(activity.getString(android.R.string.cancel))
    }
    activity.runOnUiThread {
      try {
        check(!activity.isFinishing && !activity.isDestroyed)
        BiometricPrompt(
          activity,
          ContextCompat.getMainExecutor(activity),
          object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
              val code = when (errorCode) {
                BiometricPrompt.ERROR_USER_CANCELED,
                BiometricPrompt.ERROR_NEGATIVE_BUTTON,
                BiometricPrompt.ERROR_CANCELED -> "ERR_AUTH_CANCELLED"
                BiometricPrompt.ERROR_NO_BIOMETRICS,
                BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL,
                BiometricPrompt.ERROR_HW_NOT_PRESENT,
                BiometricPrompt.ERROR_HW_UNAVAILABLE -> "ERR_AUTH_UNAVAILABLE"
                else -> "ERR_AUTH_FAILED"
              }
              promise.fail(code, errString.toString(), null)
            }

            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
              try {
                val unlocked = result.cryptoObject?.cipher
                  ?: throw IllegalStateException("Authentication returned no cipher")
                check(unlocked === cipher && activePrompt.get() === promise)
                onUnlocked(unlocked)
              } catch (error: Exception) {
                promise.fail(
                  errorCode(error),
                  error.message ?: "Authentication failed",
                  error
                )
              }
            }
          }
        ).authenticate(promptInfoBuilder.build(), BiometricPrompt.CryptoObject(cipher))
      } catch (error: Exception) {
        promise.fail("ERR_AUTH_UNAVAILABLE", "Could not start authentication", error)
      }
    }
  }

  private fun errorCode(error: Exception): String =
    if (error is KeyPermanentlyInvalidatedException) {
      "ERR_SECRET_INVALIDATED"
    } else {
      "ERR_SECRET_CRYPTO"
    }
}
