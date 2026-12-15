plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "dev.orca.wear"
    compileSdk = 37

    defaultConfig {
        // Same id as the phone app: the Data Layer pairs the two apps by applicationId and signing certificate.
        applicationId = "dev.orca.app"
        minSdk = 30
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
    }

    sourceSets {
        // Wire names and payload helpers the phone module compiles too, so the two sides cannot drift.
        getByName("main").kotlin.directories.add("../../modules/orca-watch-connectivity/android/src/main/java/dev/orca/watchwire")
    }

    buildFeatures {
        compose = true
    }
}

dependencies {
    val wearCompose = "1.7.2"
    implementation("androidx.wear.compose:compose-material3:$wearCompose")
    implementation("androidx.wear.compose:compose-foundation:$wearCompose")
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.10.2")
    implementation("com.google.android.gms:play-services-wearable:20.0.1")

    implementation("androidx.wear.protolayout:protolayout:1.4.2")
    implementation("androidx.wear.tiles:tiles:1.6.2")
    implementation("androidx.wear.watchface:watchface-complications-data-source-ktx:1.3.0")
    implementation("com.google.guava:guava:33.4.8-android")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
}
