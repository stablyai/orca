#include <jni.h>
#include <stdlib.h>
#include "_cgo_export.h"

JNIEXPORT jstring JNICALL
Java_expo_modules_orcatailscale_Tailnet_invoke(JNIEnv *env, jobject self, jstring operation, jstring value) {
    const char *op = (*env)->GetStringUTFChars(env, operation, NULL);
    const char *arg = (*env)->GetStringUTFChars(env, value, NULL);
    char *result = OrcaTailnet((char *)op, (char *)arg);
    (*env)->ReleaseStringUTFChars(env, operation, op);
    (*env)->ReleaseStringUTFChars(env, value, arg);
    jstring response = (*env)->NewStringUTF(env, result);
    free(result);
    return response;
}
